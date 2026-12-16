"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.onSheetSync = exports.onLensPdfUploaded = void 0;
const storage_1 = require("firebase-functions/v2/storage");
const google_auth_library_1 = require("google-auth-library");
const https_1 = require("firebase-functions/v2/https");
const v2_1 = require("firebase-functions/v2");
const firebase_functions_1 = require("firebase-functions");
const app_1 = require("firebase-admin/app");
const firestore_1 = require("firebase-admin/firestore");
const storage_2 = require("firebase-admin/storage");
const crypto_1 = __importDefault(require("crypto"));
const EXPECTED_BUCKET = "studio-3861763439-b3374.firebasestorage.app";
/*
 * Extraction runs on Vertex, in this project.
 *
 * It used to call the public Gemini endpoint with an API key, which meant a
 * second billing route and a second secret to look after, outside the budget
 * and quota set on this project. Vertex uses the function's own service
 * account, so there is no key to leak or rotate, the spend lands with
 * everything else, and the RFQ agent's vision reading and this extraction
 * are the same account and the same region.
 */
const VERTEX_LOCATION = process.env.VERTEX_LOCATION || "europe-west4";
/*
 * Models are named in a list, not one at a time.
 *
 * gemini-2.5-flash was deprecated on 1 December 2026 and simply stopped
 * existing on Vertex, so extraction failed with a 404 that looked like a
 * permissions or region problem. These names churn faster than anyone will
 * remember to check, so the call walks the list and uses the first that
 * answers, logging which one it was.
 *
 * Order is deliberate: newest first, then the one Google currently lists as
 * not shutting down. 3.6 and 3.7 are left out because they retire on
 * 28 January 2027 and would only buy a few weeks.
 *
 * Set VERTEX_MODEL to pin a single model and skip the list.
 */
const VERTEX_MODELS = process.env.VERTEX_MODEL
    ? [process.env.VERTEX_MODEL]
    : ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"];
const vertexAuth = new google_auth_library_1.GoogleAuth({
    scopes: "https://www.googleapis.com/auth/cloud-platform",
});
async function callVertex(parts) {
    var _a, _b, _c, _d, _e;
    const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
    if (!project)
        throw new Error("No project id in the environment, so Vertex cannot be called.");
    const client = await vertexAuth.getClient();
    const token = await client.getAccessToken();
    if (!(token === null || token === void 0 ? void 0 : token.token))
        throw new Error("Could not get a Vertex access token for this service account.");
    const body = JSON.stringify({
        contents: [{ role: "user", parts }],
        // Reading a printed figure has one right answer. A model asked to be
        // creative about digits is a liability.
        generationConfig: { temperature: 0, responseMimeType: "application/json" },
    });
    /*
     * The region is tried first, then the global endpoint.
     *
     * Every model name returned 404 in europe-west4, which is too many to be
     * deprecation: the newer Gemini models are served from the global endpoint
     * and the regional ones are not available to every project. Global routes
     * the request to wherever there is capacity, so it does not keep the
     * processing in the EU.
     *
     * That is an acceptable trade here only because the RFQ carrying the
     * customer's name never reaches the cloud, so nothing under NDA is in these
     * documents. If that ever changes, pin VERTEX_LOCATION to an EU region and
     * make sure a model actually answers there before relying on it.
     */
    const endpoints = [
        { location: VERTEX_LOCATION, host: `${VERTEX_LOCATION}-aiplatform.googleapis.com` },
        { location: "global", host: "aiplatform.googleapis.com" },
    ];
    const tried = [];
    for (const { location, host } of endpoints) {
        for (const model of VERTEX_MODELS) {
            const url = `https://${host}/v1/projects/${project}` +
                `/locations/${location}/publishers/google/models/${model}:generateContent`;
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.token}` },
                body,
            });
            const data = await res.json();
            firebase_functions_1.logger.info("Vertex status", { status: res.status, location, model });
            if (res.ok) {
                firebase_functions_1.logger.info("Vertex answered", { location, model });
                return ((_e = (_d = (_c = (_b = (_a = data === null || data === void 0 ? void 0 : data.candidates) === null || _a === void 0 ? void 0 : _a[0]) === null || _b === void 0 ? void 0 : _b.content) === null || _c === void 0 ? void 0 : _c.parts) === null || _d === void 0 ? void 0 : _d[0]) === null || _e === void 0 ? void 0 : _e.text) || "";
            }
            tried.push(`${location}/${model} -> ${res.status}`);
            /*
             * Only a missing model is worth trying another name for. A 403 is
             * permissions and a 400 is a bad request: both would fail identically
             * everywhere, so retrying spends money and buries the real error.
             */
            if (res.status !== 404) {
                throw new Error(`Vertex error ${res.status} on ${location}/${model}: ${JSON.stringify(data).slice(0, 400)}`);
            }
        }
    }
    throw new Error(`No Vertex model answered. Tried: ${tried.join(", ")}. Check Model Garden for which ` +
        "models this project can use, then set VERTEX_MODEL and VERTEX_LOCATION to match.");
}
/*
 * Two regions, and it cannot be one.
 *
 * The storage bucket is in asia-east1, and a storage-triggered function has
 * to live in the same region as the bucket it listens to. A bucket's location
 * is fixed when it is created, so this cannot move without creating a new
 * bucket and migrating every datasheet, which would change every pdfUrl
 * already stored against a lens.
 *
 * Meanwhile no Gemini Flash model runs in asia-east1 at all, so the model
 * cannot come here either. The function therefore runs beside its bucket and
 * calls Vertex in europe-west4 across regions. That costs a few hundred
 * milliseconds on a background extraction, which is not worth a migration.
 *
 * Worth knowing for the NDA question: the datasheets sit at rest in Taiwan,
 * not the EU. The region the model runs in does not change where the files
 * live. If EU residency for the documents themselves matters, it is the
 * bucket that has to move, not this.
 */
(0, v2_1.setGlobalOptions)({ region: "asia-east1", memory: "1GiB" });
function initAdmin() {
    if (!(0, app_1.getApps)().length)
        (0, app_1.initializeApp)();
}
function loadPdfParse() {
    const tryRequire = (mod) => { try {
        return require(mod);
    }
    catch (_a) {
        return null;
    } };
    const a = tryRequire("pdf-parse/dist/pdf-parse.cjs");
    if (typeof a === "function")
        return a;
    const b = tryRequire("pdf-parse/dist/pdf-parse.js");
    if (typeof b === "function")
        return b;
    const c = tryRequire("pdf-parse");
    if (typeof c === "function")
        return c;
    if (c && typeof c.default === "function")
        return c.default;
    throw new Error("pdf-parse not callable");
}
const pdfParse = loadPdfParse();
async function getFirebaseDownloadUrl(bucket, filePath) {
    var _a;
    const file = (0, storage_2.getStorage)().bucket(bucket).file(filePath);
    const [meta] = await file.getMetadata();
    const metaAny = meta;
    let token = ((_a = metaAny === null || metaAny === void 0 ? void 0 : metaAny.metadata) === null || _a === void 0 ? void 0 : _a.firebaseStorageDownloadTokens) || (metaAny === null || metaAny === void 0 ? void 0 : metaAny.firebaseStorageDownloadTokens);
    if (!token) {
        token = crypto_1.default.randomUUID();
        await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
    }
    const firstToken = String(token).split(",")[0].trim();
    return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(filePath)}?alt=media&token=${firstToken}`;
}
/** Loose part-number comparison: suppliers punctuate one lens three ways. */
function partKey(name) {
    return String(name !== null && name !== void 0 ? name : "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
/** A reader's stand-in for a blank is not a name. */
function statesAPartNumber(name) {
    const t = String(name !== null && name !== void 0 ? name : "").trim();
    if (partKey(t).length < 3)
        return false;
    return !/^\(?\s*(part\s*number|p\/?n|name)?\s*(not\s*(stated|given|specified)|unknown|n\/?a|tbd)\s*\)?$/i.test(t);
}
/**
 * The diagonal a sensor description implies, in mm.
 *
 * Pixel count times pitch where the sheet gives them, since that is the only
 * figure that is actually true; an explicit diagonal second; a width by
 * height pair last. The optical format label is never used: "1/4 inch" is
 * marketing shorthand that was 13% adrift on the VD56G3 and 30% on the
 * VD55G1.
 */
function sensorDiagonal(text) {
    const t = String(text !== null && text !== void 0 ? text : "");
    const px = t.match(/(\d{3,5})\s*\(?H?\)?\s*[x\u00d7*]\s*(\d{3,5})\s*\(?V?\)?/i);
    const pitch = t.match(/(\d+(?:\.\d+)?)\s*(?:um|\u00b5m|\u03bcm)/i);
    if (px && pitch) {
        const w = Number(px[1]) * Number(pitch[1]) / 1000;
        const h = Number(px[2]) * Number(pitch[1]) / 1000;
        if (w > 0 && h > 0)
            return Math.hypot(w, h);
    }
    const dia = t.match(/dia\.?\s*=?\s*(\d+(?:\.\d+)?)/i);
    if (dia)
        return Number(dia[1]);
    const mm = t.match(/(\d+(?:\.\d+)?)\s*[x\u00d7*]\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (mm)
        return Math.hypot(Number(mm[1]), Number(mm[2]));
    return null;
}
/**
 * Are these the same sensor?
 *
 * Within 2% on the diagonal counts as the same. Isaac's rule is that the
 * same part number measured on a different sensor is a different lens row,
 * because its angles only hold for the sensor they were measured on, so
 * getting this wrong either merges two lenses or splits one.
 */
function sameSensor(a, b) {
    const da = sensorDiagonal(a);
    const db = sensorDiagonal(b);
    if (da === null || db === null) {
        const ta = String(a !== null && a !== void 0 ? a : "").trim().toLowerCase();
        const tb = String(b !== null && b !== void 0 ? b : "").trim().toLowerCase();
        // Nothing usable stated either side is not evidence of a difference.
        if (!ta || !tb)
            return true;
        return ta === tb;
    }
    return Math.abs(da - db) / Math.max(da, db) < 0.02;
}
const MEASURED_FIELDS = [
    "sensorSize", "efl", "maxImageCircle", "fNo", "fovD", "fovH", "fovV",
    "ttl", "tvDistortion", "relativeIllumination", "chiefRayAngle",
    "mountType", "lensStructure", "countryOfOrigin",
];
const isBlank = (v) => v === undefined || v === null || String(v).trim() === "";
const SPREADSHEET = "application/vnd.spreadsheet";
/**
 * What kind of document this is, by extension.
 *
 * Only the formats Vertex can read as a document or a picture are listed.
 * Anything else is left alone rather than guessed at: a file we cannot read
 * should do nothing at all, not produce an empty lens.
 */
function fileKind(filePath) {
    var _a, _b;
    const ext = ((_b = (_a = filePath.match(/\.([a-z0-9]+)$/i)) === null || _a === void 0 ? void 0 : _a[1]) !== null && _b !== void 0 ? _b : "").toLowerCase();
    switch (ext) {
        case "pdf": return { mimeType: "application/pdf", isPdf: true };
        case "jpg":
        case "jpeg": return { mimeType: "image/jpeg", isPdf: false };
        case "png": return { mimeType: "image/png", isPdf: false };
        case "webp": return { mimeType: "image/webp", isPdf: false };
        case "heic": return { mimeType: "image/heic", isPdf: false };
        case "xlsx":
        case "xls":
        case "csv": return { mimeType: SPREADSHEET, isPdf: false };
        default: return null;
    }
}
async function getPdfText(bucket, filePath) {
    const file = (0, storage_2.getStorage)().bucket(bucket).file(filePath);
    const [buf] = await file.download();
    const data = await pdfParse(buf);
    return (data.text || "").replace(/-\n/g, "").replace(/[ \t]+/g, " ").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
}
function pickRelevantText(pdfText, maxLen) {
    const text = pdfText || "";
    if (!text)
        return "";
    const keys = ["EFL", "FNO", "F/#", "FOV", "Image Circle", "CRA", "Chief Ray", "Distortion", "Relative Illumination", "Mount", "Structure", "TTL", "Total Track"];
    const lower = text.toLowerCase();
    const chunks = [];
    keys.forEach((k) => {
        const idx = lower.indexOf(k.toLowerCase());
        if (idx >= 0)
            chunks.push(text.slice(Math.max(0, idx - 2200), Math.min(text.length, idx + 2200)));
    });
    return (chunks.length > 0 ? [...new Set(chunks)].join("\n\n") : text).slice(0, maxLen);
}
exports.onLensPdfUploaded = (0, storage_1.onObjectFinalized)({ bucket: EXPECTED_BUCKET }, async (event) => {
    var _a, _b, _c;
    initAdmin();
    const filePath = event.data.name || "";
    const bucket = event.data.bucket;
    /*
     * Datasheets do not always arrive as PDFs.
     *
     * Suppliers send a photo of a printed sheet, a screenshot, or a
     * spreadsheet. Refusing everything but PDF meant those had to be
     * converted by hand before they could be used at all.
     *
     * A picture goes the same way an image-only PDF does: Vertex reads it
     * directly. A spreadsheet does not, and is deliberately not handled here:
     * its figures are in cells, so reading it with a model would be throwing
     * away exact values in favour of a guess at them. That path belongs with
     * the engine's spreadsheet reader, which already copes with the spacer
     * columns, fullwidth labels and request-and-answer layouts these sheets use.
     */
    const kind = fileKind(filePath);
    if (!kind) {
        firebase_functions_1.logger.info("Not a file we read, skipping", { filePath });
        return;
    }
    if (kind.mimeType === SPREADSHEET) {
        firebase_functions_1.logger.info("Spreadsheet upload, not yet handled here", { filePath });
        await (0, firestore_1.getFirestore)()
            .collection(filePath.startsWith("supplier-datasheets/") ? "supplier_lenses" : "products")
            .doc(filePath.replace(/[^a-zA-Z0-9]/g, "_"))
            .set({
            sourcePath: filePath,
            extractionStatus: "needs_review",
            source: "datasheet",
            debug_error: "Spreadsheet uploads are stored but not yet read automatically. "
                + "The figures are in cells and deserve the spreadsheet reader rather than a model.",
            updatedAt: new Date(),
            createdAt: new Date(),
        }, { merge: true });
        return;
    }
    /*
     * The folder decides which database the lens goes into.
     *
     * This trigger fires on every object in the bucket and used to write
     * everything into "products", the Appleye collection, whatever folder it
     * arrived in. A supplier datasheet would have landed in the wrong
     * database without saying so. Supplier sheets go under
     * supplier-datasheets/ and into supplier_lenses; anything in a folder we
     * do not recognise is left alone rather than guessed at.
     */
    const target = filePath.startsWith("lens-pdfs/")
        ? { collection: "products", fromSupplier: false }
        : filePath.startsWith("supplier-datasheets/")
            ? { collection: "supplier_lenses", fromSupplier: true }
            : null;
    if (!target) {
        firebase_functions_1.logger.info("PDF is in no folder we extract from, skipping", { filePath });
        return;
    }
    firebase_functions_1.logger.info("Processing PDF", { filePath, bucket });
    const db = (0, firestore_1.getFirestore)();
    const safeId = filePath.replace(/[^a-zA-Z0-9]/g, "_");
    const docRef = db.collection(target.collection).doc(safeId);
    try {
        await docRef.set(Object.assign({ sourcePath: filePath, extractionStatus: "processing", updatedAt: new Date() }, (target.fromSupplier ? { source: "datasheet" } : {})), { merge: true });
        const pdfUrl = await getFirebaseDownloadUrl(bucket, filePath);
        /*
         * A picture has no text layer to look for, so do not go looking.
         * pdf-parse on a JPEG throws, and the thrown error would be recorded
         * as a failed extraction when nothing has actually gone wrong.
         */
        const fullText = kind.isPdf ? await getPdfText(bucket, filePath) : "";
        const relevantText = pickRelevantText(fullText, 12000);
        /*
         * Does this PDF have a text layer worth reading?
         *
         * Plenty of lens drawings have none at all. Sunny's 2D25A sheet returns
         * zero characters: every figure on it is drawn, not typed. Feeding that
         * emptiness to a model produced an empty lens and no explanation, which
         * is how a datasheet silently fails to become a row.
         *
         * The threshold is deliberately low. A sheet with a stray watermark or
         * a page number and nothing else has no usable text either, and it is
         * better to send the document itself than to extract from three
         * characters.
         */
        const textCharacters = fullText.replace(/\s/g, "").length;
        const hasTextLayer = kind.isPdf && textCharacters >= 200;
        firebase_functions_1.logger.info("PDF text layer", {
            filePath, textCharacters, hasTextLayer, mimeType: kind.mimeType,
        });
        const prompt = `You are a precise optical lens data extractor. This datasheet may describe ONE lens or MULTIPLE lenses for different sensor sizes.

Extract ALL lenses from this datasheet. Return ONLY a valid JSON object with no markdown, no code fences, no explanation. Just the raw JSON:
{
  "lenses": [
    {
      "name": "product name/model",
      "sensorSize": "sensor size string e.g. 1/2.8\"",
      "efl": "focal length in mm as number string",
      "maxImageCircle": "max image circle in mm",
      "fNo": "f-number",
      "fovD": "diagonal FOV in degrees",
      "fovH": "horizontal FOV in degrees",
      "fovV": "vertical FOV in degrees",
      "ttl": "total track length in mm",
      "tvDistortion": "TV distortion percentage",
      "relativeIllumination": "relative illumination percentage",
      "chiefRayAngle": "chief ray angle in degrees",
      "mountType": "mount type",
      "lensStructure": "lens structure",
      "price": null
    }
  ]
}

If the datasheet covers multiple sensor sizes, include one entry per sensor size in the lenses array. If it covers only one lens, the array will have one element.

${hasTextLayer ? `Datasheet text:
${relevantText}` : `The datasheet is attached as ${kind.isPdf ? "a PDF whose contents are drawn rather than typed" : "a photograph or screenshot of a printed sheet"}. Read the figures from the page itself.${kind.isPdf ? "" : " A photograph may be at an angle, unevenly lit or soft in places: where a digit is not clearly legible, say so in uncertainFields rather than reading it as the digit it most resembles."} Read only what is printed: never infer a value from what you know about lenses, and never compute one that is not shown.`}

For any field you are less than 85% certain of, leave the field out and name it in uncertainFields. A figure that is wrong but looks confident is far worse than one marked for checking: it gets quoted to a customer. Add "uncertainFields": ["fieldName", ...] to each lens, empty when you are sure of everything you filled in.`;
        /*
         * With no text layer, send the document itself.
         *
         * Vertex reads a PDF straight from the bucket and rasterises it, so an
         * image-only drawing needs no renderer in this runtime at all. The file
         * never leaves the project: it is passed by its gs:// path rather than
         * uploaded anywhere.
         */
        const rawText = await callVertex(hasTextLayer
            ? [{ text: prompt }]
            : [
                { fileData: { fileUri: `gs://${bucket}/${filePath}`, mimeType: kind.mimeType } },
                { text: prompt },
            ]);
        firebase_functions_1.logger.info("Vertex text output", { rawText: rawText.slice(0, 500) });
        const cleaned = rawText.replace(/```json/g, "").replace(/```/g, "").trim();
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!jsonMatch)
            throw new Error(`No JSON in AI response. Raw: ${rawText.slice(0, 300)}`);
        const parsed = JSON.parse(jsonMatch[0]);
        // Multi-lens: array of lenses
        const lensArray = Array.isArray(parsed.lenses) ? parsed.lenses : [parsed];
        // Fields the model said it was under 85% sure of, for the review screen.
        const uncertainFields = Array.isArray((_a = lensArray[0]) === null || _a === void 0 ? void 0 : _a.uncertainFields)
            ? lensArray[0].uncertainFields.filter((f) => typeof f === "string")
            : [];
        if (uncertainFields.length) {
            firebase_functions_1.logger.info("Fields needing a person", { filePath, uncertainFields });
        }
        if (lensArray.length > 1) {
            // Write staging doc for review
            await docRef.set({
                id: safeId,
                name: ((_b = lensArray[0]) === null || _b === void 0 ? void 0 : _b.name) || safeId,
                pdfUrl,
                sourcePath: filePath,
                extractionStatus: "needs_split_review",
                stagedLenses: lensArray,
                updatedAt: new Date(),
                createdAt: new Date(),
                debug_pdfText_sample: fullText.slice(0, 500),
                debug_aiRaw: rawText.slice(0, 1000),
            }, { merge: true });
            firebase_functions_1.logger.info("Multi-sensor PDF staged for review", { filePath, count: lensArray.length });
        }
        else {
            // Single lens — existing flow
            const lensData = Object.assign(Object.assign({}, lensArray[0]), { id: safeId, pdfUrl, sourcePath: filePath, 
                /*
                 * A figure the model was unsure of does not count as extracted.
                 *
                 * Under 85% it is a question, not a value, and someone has to look
                 * at the sheet. The same holds for a lens read off a drawing with
                 * no text layer: there is no second source to check it against, so
                 * it is reviewed before it joins the searchable set.
                 */
                extractionStatus: (uncertainFields.length > 0 || !hasTextLayer)
                    ? "needs_review"
                    : "extracted", uncertainFields, readFromImage: !hasTextLayer, updatedAt: new Date(), createdAt: new Date(), debug_pdfText_sample: fullText.slice(0, 500), debug_aiRaw: rawText.slice(0, 1000) });
            /*
             * Put this on the lens it belongs to, not on its own filename.
             *
             * The document id used to come from the storage path, so the same
             * lens uploaded as 2D25A-0JG.pdf and 2D25A-0JG[ Model (1).pdf became
             * two rows with the same name. The part number decides where a lens
             * lives; the filename only decides where to report a failure.
             *
             * Isaac's rules, unchanged from the engine: a figure already in the
             * database is never overwritten by an upload, only blanks are
             * filled, a disagreement is recorded rather than resolved, and the
             * same part number on a different sensor becomes its own row because
             * its angles only hold for the sensor they were measured on.
             */
            const name = (_c = lensArray[0]) === null || _c === void 0 ? void 0 : _c.name;
            let home = docRef;
            let action = "new lens";
            const conflicts = {};
            if (statesAPartNumber(name)) {
                const key = partKey(name);
                const existing = await db.collection(target.collection)
                    .where("partKey", "==", key).get();
                const onSameSensor = existing.docs.find((doc) => sameSensor(lensData.sensorSize, doc.data().sensorSize));
                if (onSameSensor) {
                    home = onSameSensor.ref;
                    action = "filled gaps on the existing lens";
                    const have = onSameSensor.data();
                    for (const field of MEASURED_FIELDS) {
                        const mine = lensData[field];
                        const theirs = have[field];
                        if (isBlank(mine))
                            continue;
                        if (isBlank(theirs))
                            continue; // a blank is ours to fill
                        if (String(mine).trim() === String(theirs).trim())
                            continue;
                        // Both say something and they differ. Keep what is there and
                        // record the disagreement: a revised lens and a sheet sent in
                        // error look identical from here.
                        conflicts[field] = `database ${theirs}, this sheet ${mine}`;
                        delete lensData[field];
                    }
                }
                else if (existing.size > 0) {
                    action = "new row, measured on a different sensor";
                    home = db.collection(target.collection)
                        .doc(`${key}__${partKey(lensData.sensorSize) || "OTHERSENSOR"}`);
                }
                else {
                    home = db.collection(target.collection).doc(key);
                }
            }
            const merged = Object.assign(Object.assign(Object.assign({}, lensData), { id: home.id, partKey: statesAPartNumber(name) ? partKey(name) : null }), (Object.keys(conflicts).length
                ? {
                    conflicts,
                    extractionStatus: "needs_review",
                }
                : {}));
            await home.set(merged, { merge: true });
            /*
             * The filename-shaped placeholder has done its job. Leaving it would
             * recreate exactly the duplicate this is meant to prevent.
             */
            if (home.id !== docRef.id)
                await docRef.delete().catch(() => undefined);
            firebase_functions_1.logger.info("Lens extracted successfully", {
                filePath,
                name,
                action,
                docId: home.id,
                conflicts: Object.keys(conflicts),
            });
        }
    }
    catch (err) {
        firebase_functions_1.logger.error("Extraction failed", { filePath, error: err.message });
        await docRef.set({ extractionStatus: "failed", debug_error: err.message, updatedAt: new Date() }, { merge: true });
    }
});
// ─── Sheets → Firestore Sync ───────────────────────────────────────────────
exports.onSheetSync = (0, https_1.onRequest)({ secrets: ["SHEETS_SYNC_SECRET"], timeoutSeconds: 540, memory: "2GiB" }, async (req, res) => {
    initAdmin();
    const secret = process.env.SHEETS_SYNC_SECRET;
    const authHeader = req.headers["x-sync-secret"] || "";
    if (!secret || authHeader !== secret) {
        firebase_functions_1.logger.warn("onSheetSync: unauthorized request");
        res.status(401).json({ error: "Unauthorized" });
        return;
    }
    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: "Missing or empty rows array" });
        return;
    }
    const db = (0, firestore_1.getFirestore)();
    const collection = db.collection("supplier_lenses");
    // 1. Fetch all existing docs (name → id)
    const existingSnap = await collection.select("name", "source").get();
    const existingByName = new Map();
    existingSnap.docs.forEach(doc => {
        const n = (doc.data().name || "").trim();
        if (n)
            existingByName.set(n, doc.id);
    });
    // 2. Incoming names set
    const incomingNames = new Set(rows.map(r => (r.name || "").trim()).filter(Boolean));
    /*
     * 3. Delete orphans (in sheet no longer).
     *
     * Lenses added from an uploaded datasheet are not in the Google Sheet and
     * never will be, so without this check the next sync would delete every
     * one of them: the lens disappears, the datasheet link with it, and
     * nobody finds out until someone searches for a lens that used to be
     * there. A row that came from a datasheet is only removed deliberately.
     */
    const toDelete = existingSnap.docs.filter(doc => {
        const data = doc.data();
        if (data.source === "datasheet")
            return false;
        const n = (data.name || "").trim();
        return n && !incomingNames.has(n);
    });
    firebase_functions_1.logger.info("onSheetSync: orphans to delete", {
        count: toDelete.length,
        keptFromDatasheets: existingSnap.docs.filter(d => d.data().source === "datasheet").length,
    });
    for (let i = 0; i < toDelete.length; i += 500) {
        const batch = db.batch();
        toDelete.slice(i, i + 500).forEach(doc => batch.delete(doc.ref));
        await batch.commit();
    }
    // 4. Upsert all rows
    let upserted = 0;
    for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const batch = db.batch();
        for (const row of chunk) {
            const name = (row.name || "").trim();
            if (!name)
                continue;
            const existingId = existingByName.get(name);
            const docRef = existingId ? collection.doc(existingId) : collection.doc();
            batch.set(docRef, Object.assign(Object.assign(Object.assign({}, row), { syncedFromSheet: true, 
                /*
                 * The part number, normalised, so an uploaded datasheet can find
                 * the lens it belongs to.
                 *
                 * Without this every upload creates a new row, because the match
                 * queries this field and the sheet rows would not carry it. The
                 * sync writes every row each time, so one run backfills the lot.
                 */
                partKey: statesAPartNumber(name) ? partKey(name) : null, updatedAt: firestore_1.FieldValue.serverTimestamp() }), (existingId ? {} : { createdAt: firestore_1.FieldValue.serverTimestamp() })), { merge: true });
            upserted++;
        }
        await batch.commit();
    }
    // 5. Clear stale sync_conflicts
    const conflictsSnap = await db.collection("sync_conflicts").select().get();
    for (let i = 0; i < conflictsSnap.docs.length; i += 500) {
        const batch = db.batch();
        conflictsSnap.docs.slice(i, i + 500).forEach(doc => batch.delete(doc.ref));
        await batch.commit();
    }
    firebase_functions_1.logger.info("onSheetSync: complete", { upserted, deleted: toDelete.length });
    res.status(200).json({ ok: true, upserted, deleted: toDelete.length, errors: 0 });
});
//# sourceMappingURL=index.js.map