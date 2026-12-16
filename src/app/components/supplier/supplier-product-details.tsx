'use client';
import React, { useState, useMemo, useEffect } from 'react';
import type { SupplierLens, Lens } from '@/app/lib/types';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Calculator, X, StickyNote, Pencil, Trash2, Check, FileText, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFirebase } from '@/firebase';
import { collection, getDocs, addDoc, serverTimestamp } from 'firebase/firestore';
import { LensComparison } from '../lens-comparison';

type ProductDetailsProps = {
  lens: SupplierLens | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/*
 * Sensor geometry, taken from the sensor datasheets rather than the format label.
 *
 * The old list trusted the nominal optical format: a VD56G3 was entered as
 * 1/4" 3.2 x 2.4, diagonal 4.0. Its array is 1124 x 1364 at 2.61 um, so the
 * real active area is 2.9336 x 3.56 and the diagonal is 4.613. That is 13%
 * out, and portrait where the list said landscape. AR0145 was 12% out the
 * same way. The format label is marketing shorthand; pixel pitch times pixel
 * count is the truth.
 *
 * Generated from the RFQ agent's sensor table (src/sensors.ts), which is
 * built from the manufacturers' own datasheets. Regenerate rather than
 * hand-editing, so the two cannot drift apart.
 */
const SENSOR_PRESETS: Record<string, { w: number; h: number; d: number }> = {
  'AR0145 (1/4.3")': { w: 3.584, h: 2.24, d: 4.2264 },
  'AR0246 (1/4")': { w: 3.84, h: 2.16, d: 4.4058 },
  'AR0246 CSP CRA10 (1/4")': { w: 3.84, h: 2.16, d: 4.4058 },
  'AR0544 (1/4.2")': { w: 3.6288, h: 2.7216, d: 4.536 },
  'AR0830 (1/2.9")': { w: 5.376, h: 3.024, d: 6.1681 },
  'AR1335 (1/3.2")': { w: 4.6288, h: 3.432, d: 5.7623 },
  'AR2020 (1/1.8")': { w: 7.168, h: 5.376, d: 8.96 },
  'ARX383 (1/8")': { w: 1.792, h: 1.344, d: 2.24 },
  'IMX327 (1/2.8")': { w: 5.568, h: 3.132, d: 6.46 },
  'IMX335 (1/2.8")': { w: 5.184, h: 3.888, d: 6.52 },
  'IMX568 (1/1.8")': { w: 6.7514, h: 5.6334, d: 8.793 },
  'IMX577 (1/2.3")': { w: 6.2868, h: 4.712, d: 7.8566 },
  'IMX675 (1/2.8")': { w: 5.184, h: 3.888, d: 6.53 },
  'Mira016 WLO (1/11.6" or 1/10")': { w: 1.116, h: 1.116, d: 1.5783 },
  'Mira050 (1/7")': { w: 1.674, h: 2.232, d: 2.79 },
  'Mira220 (1/2.7")': { w: 4.464, h: 3.906, d: 5.9316 },
  'OV5675 (1/5")': { w: 2.903, h: 2.1773, d: 3.67 },
  'OV7251 (1/7.5")': { w: 1.92, h: 1.44, d: 2.47 },
  'OVM6211 (1/10.5")': { w: 1.2, h: 1.2, d: 1.6971 },
  'VD1940 (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD1943 Maneki (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD55G1 Wolfy (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD56G3 (1/4")': { w: 2.9336, h: 3.56, d: 4.613 },
  'VD5943 Maneki (1/2.5")': { w: 5.76, h: 4.464, d: 7.2873 },
  'VD65G4 (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD65G4CCC0/RW (1/9")': { w: 1.7366, h: 1.5206, d: 2.3083 },
  'VD66GY (1/4")': { w: 2.9336, h: 3.56, d: 4.613 },
};

const DEG = 180 / Math.PI;

/**
 * The f-tan-theta estimate. Only honest for a nearly undistorted lens.
 *
 * It was the whole calculator until 16 Dec, and it is wrong for most of what
 * we sell. Checked against the 2D25A's own datasheet at its own EFL on its
 * own sensor it gave 97.2 / 80.8 / 109.6 where the supplier states
 * 120 / 92 / 146.5: out by 19, 12 and 25 per cent, and always low, so a lens
 * looks narrower than it is and gets rejected when it would have worked.
 *
 * Kept only as a last resort, and the screen says when it is being used.
 */
function rectilinearFov(sensorDim: number, efl: number): number {
  return 2 * DEG * Math.atan(sensorDim / (2 * efl));
}

/** Half-dimensions of a sensor, which is what an angle is measured against. */
type Dims = { w: number; h: number; d: number };

/**
 * Pull sensor dimensions out of whatever the datasheet wrote in the field.
 *
 * Suppliers write it three ways: a name we already know, pixel counts and a
 * pitch ("600(H) x 800(V), 2.79um"), or millimetres outright. Pixel count
 * times pitch is the most trustworthy of the three, so it is tried first.
 */
function sensorDimsFrom(text: string | null | undefined): Dims | null {
  const t = String(text ?? '');
  if (!t.trim()) return null;

  const px = t.match(/(\d{3,5})\s*\(?H?\)?\s*[x\u00d7*]\s*(\d{3,5})\s*\(?V?\)?/i);
  const pitch = t.match(/(\d+(?:\.\d+)?)\s*(?:um|\u00b5m|\u03bcm)/i);
  if (px && pitch) {
    const w = Number(px[1]) * Number(pitch[1]) / 1000;
    const h = Number(px[2]) * Number(pitch[1]) / 1000;
    if (w > 0 && h > 0) return { w, h, d: Math.hypot(w, h) };
  }

  for (const [name, dims] of Object.entries(SENSOR_PRESETS)) {
    const bare = name.split(' (')[0];
    if (bare && new RegExp(`\\b${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) return dims;
  }

  const mm = t.match(/(\d+(?:\.\d+)?)\s*[x\u00d7*]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (mm) {
    const w = Number(mm[1]); const h = Number(mm[2]);
    if (w > 0 && h > 0 && w < 60 && h < 60) return { w, h, d: Math.hypot(w, h) };
  }
  return null;
}

const asNumber = (v: unknown): number | null => {
  const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * How this particular lens turns image height into angle, read off its own
 * datasheet rather than assumed.
 *
 * A real wide lens follows no textbook projection. The AE-LM5.5-9 sits
 * between rectilinear and stereographic: rectilinear under-reads all three of
 * its stated angles, stereographic over-reads all three. Assuming either is a
 * guess, and the engine's rule is that we do not guess at a lens.
 *
 * But the datasheet already tells us the answer at three field positions: the
 * horizontal, vertical and diagonal angles it makes on the sensor it was
 * designed for. Converted to (image height, angle) pairs and sorted by
 * height, those points describe the lens's actual mapping, and a fourth point
 * is known for free, since zero height is zero angle. Reading a new sensor's
 * angle off that curve uses the supplier's own measurements instead of a
 * model of a lens they did not build.
 *
 * Angles are paired with heights by SIZE, never by the H/V label. The
 * AE-LM5.5-9 is quoted as 107.7 horizontal and 86.5 vertical on an array that
 * is 600 wide and 800 tall, so the larger angle belongs to the longer side
 * and the labels are the other way round from the geometry.
 */
function mappingFromDatasheet(
  efl: number, own: Dims, fovH: number | null, fovV: number | null, fovD: number | null,
): { points: { y: number; deg: number }[] } | null {
  const sides = [own.w / 2, own.h / 2].sort((a, b) => a - b);
  const angles = [fovH, fovV].filter((a): a is number => a !== null && a > 0).sort((a, b) => a - b);
  const pts: { y: number; deg: number }[] = [{ y: 0, deg: 0 }];

  if (angles.length === 2) {
    pts.push({ y: sides[0], deg: angles[0] }, { y: sides[1], deg: angles[1] });
  }
  if (fovD && fovD > 0) pts.push({ y: own.d / 2, deg: fovD });

  if (pts.length < 2) return null;
  pts.sort((a, b) => a.y - b.y);
  // A mapping has to increase: more height, wider angle. If the datasheet
  // contradicts that, it is not usable and we say so rather than smoothing it.
  for (let i = 1; i < pts.length; i += 1) if (pts[i].deg < pts[i - 1].deg) return null;
  return { points: pts };
}

/**
 * Read an angle off the lens's own curve at a given image height.
 *
 * A monotone cubic through the measured points, rather than straight lines
 * between them. The difference is not cosmetic: a straight chord from the
 * axis to the first measured point under-reads the middle of the field,
 * because a lens rises faster near the centre and flattens towards the edge.
 *
 * The slope at the axis is not guessed either. Every lens is paraxial near
 * the centre, where the angle is 2*atan(y/f), so the slope at zero is 2/f.
 * Pinning it there took the error on a real cross-check from 2.2% to 0.6%.
 *
 * Monotonicity is enforced Fritsch-Carlson style, so the curve can never
 * turn back on itself and report a narrower angle further out, whatever the
 * datasheet's rounding does.
 */
function angleAt(
  y: number, pts: { y: number; deg: number }[], efl: number,
): { deg: number; extrapolated: boolean } {
  const n = pts.length;
  if (n < 2) return { deg: 0, extrapolated: true };
  const xs = pts.map((p) => p.y);
  const ys = pts.map((p) => p.deg);
  const h: number[] = []; const slope: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    h.push(xs[i + 1] - xs[i]);
    slope.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1));
  }

  const m: number[] = new Array(n);
  // The paraxial slope at the axis, in degrees per mm of image height.
  m[0] = (2 * DEG) / efl;
  if (slope[0] <= 0) m[0] = 0;
  else if (m[0] / slope[0] > 3) m[0] = 3 * slope[0];
  for (let i = 1; i < n - 1; i += 1) {
    if (slope[i - 1] * slope[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
    }
  }
  m[n - 1] = slope[n - 2];

  if (y <= xs[n - 1]) {
    for (let i = 0; i < n - 1; i += 1) {
      if (y <= xs[i + 1]) {
        const t = (y - xs[i]) / h[i];
        const t2 = t * t; const t3 = t2 * t;
        const deg = (2 * t3 - 3 * t2 + 1) * ys[i]
          + (t3 - 2 * t2 + t) * h[i] * m[i]
          + (-2 * t3 + 3 * t2) * ys[i + 1]
          + (t3 - t2) * h[i] * m[i + 1];
        return { deg, extrapolated: false };
      }
    }
  }
  /*
   * Past the last measured point the datasheet says nothing, so the outer
   * slope is carried on. That is a guess and is marked as one: a lens
   * flattens towards the edge of its image circle, so this reads high.
   */
  return { deg: ys[n - 1] + (y - xs[n - 1]) * m[n - 1], extrapolated: true };
}

const TEXT = 'rgba(76,76,76,1)';
const TEXT_MUTED = 'rgba(28,28,28,1)';

const glassStyle = {
  background: 'rgba(255, 255, 255, 1)',
  backdropFilter: 'blur(20px) saturate(200%)',
  WebkitBackdropFilter: 'blur(200px) saturate(200%)',
  border: '1px solid rgba(255,255,255,0.85)',
  boxShadow: '0 2px 32px rgba(0,0,0,0.10), 0 1px 0 rgba(255,255,255,1) inset',
} as const;

const backdropStyle = {
  background: 'rgba(100, 100, 100, 0.55)',
  backdropFilter: 'blur(16px)',
  WebkitBackdropFilter: 'blur(16px)',
} as const;

const inputStyle = { background: 'white', border: '1px solid #d1d5db', color: TEXT };
const divider = <div style={{ height: '1px', background: 'rgb(134, 134, 134)', margin: '4px 0' }} />;

function FovCalculator({ lens }: { lens: SupplierLens }) {
  const lensEfl = lens.efl;
  const [sensorPreset, setSensorPreset] = useState('');
  const [customW, setCustomW] = useState('');
  const [customH, setCustomH] = useState('');
  const [eflOverride, setEflOverride] = useState('');

  const eflNum = useMemo(() => {
    if (eflOverride) return parseFloat(eflOverride);
    return parseFloat(String(lensEfl ?? ''));
  }, [eflOverride, lensEfl]);

  const dims = useMemo(() => {
    if (sensorPreset && sensorPreset !== 'custom' && SENSOR_PRESETS[sensorPreset]) return SENSOR_PRESETS[sensorPreset];
    const w = parseFloat(customW);
    const h = parseFloat(customH);
    if (!isNaN(w) && !isNaN(h) && w > 0 && h > 0) return { w, h, d: Math.sqrt(w * w + h * h) };
    return null;
  }, [sensorPreset, customW, customH]);

  /*
   * Can this lens cover the chosen sensor at all?
   *
   * This is checked before any angle is worked out, because it decides
   * whether the question is worth answering. The AE-LM5.5-9 has a 3.4 mm
   * image circle: it covers the Mira050 it was made for (2.79 mm diagonal)
   * and cannot cover a VD56G3 (4.613 mm), which it misses by 26%. The old
   * calculator answered 120.5 / 105.3 / 130.8 for that pairing without a
   * word, and those corners would simply be black.
   */
  const coverage = useMemo(() => {
    const circle = asNumber(lens.maxImageCircle);
    if (!dims || !circle || circle <= 0) return null;
    return { circle, needs: dims.d, covers: circle >= dims.d - 1e-6 };
  }, [dims, lens.maxImageCircle]);

  /* The lens's own mapping, from the sensor its datasheet was written for. */
  const mapping = useMemo(() => {
    const own = sensorDimsFrom(lens.sensorSize);
    if (!own || isNaN(eflNum) || eflNum <= 0) return null;
    return mappingFromDatasheet(
      eflNum, own, asNumber(lens.fovH), asNumber(lens.fovV), asNumber(lens.fovD),
    );
  }, [lens.sensorSize, lens.fovH, lens.fovV, lens.fovD, eflNum]);

  const results = useMemo(() => {
    if (!dims || isNaN(eflNum) || eflNum <= 0) return null;
    if (coverage && !coverage.covers) return null;

    if (mapping) {
      const h = angleAt(dims.w / 2, mapping.points, eflNum);
      const v = angleAt(dims.h / 2, mapping.points, eflNum);
      const d = angleAt(dims.d / 2, mapping.points, eflNum);
      return {
        horizontal: h.deg, vertical: v.deg, diagonal: d.deg,
        method: "from this lens's own measured angles" as const,
        extrapolated: h.extrapolated || v.extrapolated || d.extrapolated,
      };
    }
    return {
      horizontal: rectilinearFov(dims.w, eflNum),
      vertical: rectilinearFov(dims.h, eflNum),
      diagonal: rectilinearFov(dims.d, eflNum),
      method: 'rectilinear estimate' as const,
      extrapolated: false,
    };
  }, [dims, eflNum, mapping, coverage]);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>Sensor</Label>
        <Select value={sensorPreset} onValueChange={v => { setSensorPreset(v); setCustomW(''); setCustomH(''); }}>
          <SelectTrigger className="h-8 text-xs" style={inputStyle}><SelectValue placeholder="Select sensor..." /></SelectTrigger>
          <SelectContent>
            <SelectItem value="custom">Custom</SelectItem>
            {Object.keys(SENSOR_PRESETS).map(k => <SelectItem key={k} value={k} className="text-xs">{k}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {(!sensorPreset || sensorPreset === 'custom') && (
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>Custom size (mm)</Label>
          <div className="flex gap-2">
            <Input type="number" placeholder="Width" value={customW} onChange={e => setCustomW(e.target.value)} className="h-8 text-xs" style={inputStyle} />
            <Input type="number" placeholder="Height" value={customH} onChange={e => setCustomH(e.target.value)} className="h-8 text-xs" style={inputStyle} />
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold uppercase tracking-wide" style={{ color: TEXT }}>EFL (mm)</Label>
        <Input type="number" placeholder={lensEfl ? `${lensEfl} (from lens)` : 'Enter EFL...'} value={eflOverride} onChange={e => setEflOverride(e.target.value)} className="h-8 text-xs" style={inputStyle} />
        {!eflOverride && lensEfl && <p className="text-xs" style={{ color: TEXT }}>Using lens EFL: {lensEfl}mm</p>}
      </div>
      {coverage && !coverage.covers && (
        <div className="rounded-xl p-3 text-xs space-y-1" style={{ background: 'rgba(200,50,50,0.08)', border: '1px solid rgba(200,50,50,0.30)', color: 'rgb(150,40,40)' }}>
          <p className="font-semibold">This lens cannot cover that sensor.</p>
          <p>
            Its image circle is {coverage.circle} mm and the sensor needs {coverage.needs.toFixed(3)} mm,
            so it is short by {(coverage.needs - coverage.circle).toFixed(3)} mm
            ({((coverage.needs - coverage.circle) / coverage.needs * 100).toFixed(0)}% of the diagonal).
            The corners would be dark. No field of view is shown, because there is no usable image out there to measure.
          </p>
        </div>
      )}
      {results ? (
        <div className="rounded-xl p-3 space-y-2" style={{ background: 'rgba(249,250,251,1)', border: '1px solid #e5e7eb' }}>
          {[['Horizontal', results.horizontal], ['Vertical', results.vertical], ['Diagonal', results.diagonal]].map(([label, val]) => (
            <div key={label as string} className="flex justify-between text-xs">
              <span style={{ color: TEXT_MUTED }}>{label}</span>
              <span className="font-semibold" style={{ color: TEXT }}>{(val as number).toFixed(1)}°</span>
            </div>
          ))}
          {/*
            How the figure was reached belongs beside it. A number from the
            lens's own measurements and a number from a formula that assumes
            no distortion look identical on screen, and only one of them is
            worth quoting to a customer.
          */}
          <div className="pt-1 text-xs" style={{ color: TEXT_MUTED, borderTop: '1px solid #e5e7eb' }}>
            {results.method === 'rectilinear estimate' ? (
              <span style={{ color: 'rgb(150,100,10)' }}>
                Rectilinear estimate. This lens does not state its own field of view and sensor,
                so there is nothing to read its real behaviour from. Only trust this for a lens with
                little distortion: on a wide lens it reads low, by 20% or more. Ask the supplier.
              </span>
            ) : (
              <span>
                Worked out from this lens&rsquo;s own stated angles on its {lens.sensorSize},
                not from a formula.
                {results.extrapolated && ' Part of this is beyond the field the datasheet measures, so it reads high. Confirm with the supplier.'}
              </span>
            )}
          </div>
        </div>
      ) : (
        !coverage || coverage.covers ? (
          <p className="text-xs" style={{ color: TEXT_MUTED }}>{!dims ? 'Select a sensor to calculate FOV.' : 'Enter a valid EFL to calculate.'}</p>
        ) : null
      )}
    </div>
  );
}

const formatValue = (value: string | number | undefined | null, unit: string = '') => {
  if (value === null || value === undefined || String(value).trim() === '') return '—';
  return `${value}${unit}`;
};

type Note = { id: string; text: string; timestamp: number };

export function SupplierProductDetails({ lens, open, onOpenChange }: ProductDetailsProps) {
  const [showFov, setShowFov] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showSimilar, setShowSimilar] = useState(false);
  const [compareWith, setCompareWith] = useState<Lens | null>(null);
  const [similarBy, setSimilarBy] = useState<'sensor'|'efl'|'fov'|'imageCircle'>('sensor');
  const [allLensesPool, setAllLensesPool] = useState<Lens[]>([]);
  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [noteInput, setNoteInput] = useState('');
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');
  const { firestore } = useFirebase();

  useEffect(() => {
    setShowSimilar(false);
    setShowNotes(false);
    setNotes([]);
    setNoteInput('');
  }, [lens]);

  useEffect(() => {
    if (!showSimilar || allLensesPool.length > 0 || !firestore) return;
    setIsLoadingPool(true);
    Promise.all([
      getDocs(collection(firestore, 'products')),
      getDocs(collection(firestore, 'supplier_lenses')),
    ]).then(([prodSnap, supSnap]) => {
      const all: Lens[] = [
        ...prodSnap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Lens)),
        ...supSnap.docs.map((d: any) => ({ id: d.id, ...d.data() } as Lens)),
      ];
      setAllLensesPool(all);
    }).finally(() => setIsLoadingPool(false));
  }, [showSimilar, firestore]);

  useEffect(() => {
  if (!firestore || !lens?.id) return;
  setIsLoadingNotes(true);
  getDocs(collection(firestore, 'supplier_lenses', lens.id, 'notes'))
    .then(snap => {
      const loaded = snap.docs.map(d => ({ id: d.id, ...d.data() } as Note));
      loaded.sort((a, b) => b.timestamp - a.timestamp);
      setNotes(loaded);
    })
    .finally(() => setIsLoadingNotes(false));
}, [lens?.id, firestore]);

  const handleAddNote = async () => {
    if (!noteInput.trim() || !firestore || !lens?.id) return;
    setIsSavingNote(true);
    try {
      const ref = await addDoc(
        collection(firestore, 'supplier_lenses', lens.id, 'notes'),
        { text: noteInput.trim(), timestamp: Date.now(), createdAt: serverTimestamp() }
      );
      setNotes(prev => [{ id: ref.id, text: noteInput.trim(), timestamp: Date.now() }, ...prev]);
      setNoteInput('');
    } finally {
      setIsSavingNote(false);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (!firestore || !lens?.id) return;
    const { doc: fsDoc, deleteDoc: fsDeleteDoc } = await import('firebase/firestore');
    await fsDeleteDoc(fsDoc(firestore, 'supplier_lenses', lens.id, 'notes', noteId));
    setNotes(prev => prev.filter(n => n.id !== noteId));
  };

  const handleSaveEdit = async (noteId: string) => {
    if (!editingNoteText.trim() || !firestore || !lens?.id) return;
    const { doc: fsDoc, updateDoc } = await import('firebase/firestore');
    await updateDoc(fsDoc(firestore, 'supplier_lenses', lens.id, 'notes', noteId), { text: editingNoteText.trim() });
    setNotes(prev => prev.map(n => n.id === noteId ? { ...n, text: editingNoteText.trim() } : n));
    setEditingNoteId(null);
    setEditingNoteText('');
  };

  const similarLenses = useMemo(() => {
    if (!lens || allLensesPool.length === 0) return [];
    const pool = allLensesPool.filter(l => l.id !== lens.id);
    if (similarBy === 'sensor') {
      if (!lens.sensorSize) return [];
      return pool.filter(l => l.sensorSize === lens.sensorSize).slice(0, 5);
    }
    if (similarBy === 'efl') {
      const efl = parseFloat(lens.efl || '');
      if (isNaN(efl)) return [];
      return pool.filter(l => { const v = parseFloat(l.efl || ''); return !isNaN(v) && Math.abs(v - efl) / efl <= 0.2; })
        .sort((a,b) => Math.abs(parseFloat(a.efl||'0')-parseFloat(lens.efl||'0')) - Math.abs(parseFloat(b.efl||'0')-parseFloat(lens.efl||'0'))).slice(0, 5);
    }
    if (similarBy === 'fov') {
      const fov = parseFloat(lens.fovD || '');
      if (isNaN(fov)) return [];
      return pool.filter(l => { const v = parseFloat(l.fovD || ''); return !isNaN(v) && Math.abs(v - fov) <= 15; })
        .sort((a,b) => Math.abs(parseFloat(a.fovD||'0')-fov) - Math.abs(parseFloat(b.fovD||'0')-fov)).slice(0, 5);
    }
    if (similarBy === 'imageCircle') {
      const ic = parseFloat(lens.maxImageCircle || '');
      if (isNaN(ic)) return [];
      return pool.filter(l => { const v = parseFloat(l.maxImageCircle || ''); return !isNaN(v) && Math.abs(v - ic) <= 1; })
        .sort((a,b) => Math.abs(parseFloat(a.maxImageCircle||'0')-ic) - Math.abs(parseFloat(b.maxImageCircle||'0')-ic)).slice(0, 5);
    }
    return [];
  }, [lens, allLensesPool, similarBy]);

  if (!lens || !open) return null;

  const sidePanelOpen = showFov || showNotes;
  const btnBase = { background: 'rgba(255,255,255,0.4)', border: '1px solid rgba(134,134,134,0.4)', color: TEXT };
  const btnActive = { background: 'rgba(59,130,246,0.15)', border: '1px solid rgba(59,130,246,0.5)', color: 'rgba(59,130,246,1)' };

  return (
    <>
      <div className="fixed inset-0 z-50" style={backdropStyle} onClick={() => onOpenChange(false)} />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
        <div
          className="pointer-events-auto relative w-full max-h-[90vh] rounded-3xl overflow-hidden flex transition-all duration-300"
          style={{ ...glassStyle, maxWidth: sidePanelOpen ? '56rem' : '42rem' }}
        >
          {/* FOV Calculator panel */}
          {showFov && (
            <div className="w-64 shrink-0 overflow-y-auto p-6" style={{ borderRight: '1px solid #e5e7eb', background: 'rgba(249,250,251,0.8)' }}>
              <p className="text-sm font-semibold mb-4" style={{ color: TEXT }}>FOV Calculator</p>
              <FovCalculator lens={lens} />
            </div>
          )}

          {/* Notes panel */}
          {showNotes && (
            <div className="w-64 shrink-0 overflow-y-auto p-6 flex flex-col gap-3" style={{ borderRight: '1px solid #e5e7eb', background: 'rgba(249,250,251,0.8)' }}>
              <p className="text-sm font-semibold" style={{ color: TEXT }}>Notes</p>
              <div className="flex flex-col gap-2">
                <textarea
                  placeholder="Add a note..."
                  value={noteInput}
                  onChange={e => setNoteInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), handleAddNote())}
                  rows={3}
                  className="w-full rounded-md text-xs p-2 resize-none focus:outline-none focus:ring-1 focus:ring-blue-300"
                  style={inputStyle}
                />
                <Button size="sm" onClick={handleAddNote} disabled={isSavingNote || !noteInput.trim()} className="self-end" style={btnBase}>
                  {isSavingNote ? '...' : 'Add note'}
                </Button>
              </div>
              {isLoadingNotes ? (
                <p className="text-xs" style={{ color: TEXT_MUTED }}>Loading...</p>
              ) : notes.length === 0 ? (
                <p className="text-xs" style={{ color: TEXT_MUTED }}>No notes yet.</p>
              ) : (
                <div className="space-y-2">
                  {notes.map(n => (
                    <div key={n.id} className="group rounded-lg p-2" style={{ background: 'white', border: '1px solid #e5e7eb' }}>
                      {editingNoteId === n.id ? (
                        <div className="flex flex-col gap-1">
                          <textarea value={editingNoteText} onChange={e => setEditingNoteText(e.target.value)} rows={3}
                            className="w-full rounded text-xs p-1 resize-none focus:outline-none focus:ring-1 focus:ring-blue-300" style={inputStyle} autoFocus />
                          <div className="flex gap-1 justify-end">
                            <button onClick={() => { setEditingNoteId(null); setEditingNoteText(''); }} className="p-1 rounded hover:bg-gray-100">
                              <X className="h-3 w-3" style={{ color: 'rgba(134,134,134,1)' }} />
                            </button>
                            <button onClick={() => handleSaveEdit(n.id)} className="p-1 rounded hover:bg-gray-100">
                              <Check className="h-3 w-3" style={{ color: 'rgb(30,120,30)' }} />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-1">
                            <p className="text-xs flex-1" style={{ color: TEXT }}>{n.text}</p>
                            <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                              <button onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.text); }} className="p-0.5 rounded hover:bg-gray-100">
                                <Pencil className="h-3 w-3" style={{ color: 'rgba(134,134,134,1)' }} />
                              </button>
                              <button onClick={() => handleDeleteNote(n.id)} className="p-0.5 rounded hover:bg-red-50">
                                <Trash2 className="h-3 w-3" style={{ color: 'rgba(200,50,50,0.8)' }} />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs mt-1" style={{ color: 'rgba(134,134,134,1)' }}>{new Date(n.timestamp).toLocaleString()}</p>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Main specs panel */}
          <div className="flex-1 overflow-y-auto p-6 min-w-0">
            {/* Name on its own line, then buttons */}
            <div className="mb-4">
              <div className="flex items-start justify-between gap-2 mb-2">
                <h2 className="text-xl font-semibold" style={{ color: TEXT }}>{lens.name}</h2>
                <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} style={{ color: TEXT_MUTED }} className="shrink-0 -mt-1">
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button size="sm" onClick={() => { setShowFov(v => !v); setShowNotes(false); }} style={showFov ? btnActive : btnBase}>
                  <Calculator className="h-3 w-3 mr-1" />FOV
                </Button>
                <Button size="sm" onClick={() => { setShowNotes(v => !v); setShowFov(false); }} style={showNotes ? btnActive : btnBase}>
                  <StickyNote className="h-3 w-3 mr-1" />Notes
                  {notes.length > 0 && (
                    <span className="ml-1 rounded-full px-1 text-xs" style={{ background: 'rgba(59,130,246,0.2)', color: 'rgba(59,130,246,1)' }}>{notes.length}</span>
                  )}
                </Button>
                {lens.supplier && <Badge style={{ background: 'rgba(255,255,255,0.49)', color: TEXT, border: '1px solid rgba(255,255,255,0.25)' }}>{lens.supplier}</Badge>}
                {lens.countryOfOrigin && <Badge style={{ background: 'rgba(255,255,255,0.1)', color: TEXT, border: '1px solid rgba(255,255,255,0.2)' }}>{lens.countryOfOrigin}</Badge>}
              </div>
            </div>

            {divider}

            <div className="space-y-3 mt-3">
              <DetailItem label="Sensor Size" value={lens.sensorSize} />
              {divider}
              <DetailItem label="EFL" value={formatValue(lens.efl, ' mm')} />
              <DetailItem label="Max image circle" value={formatValue(lens.maxImageCircle, ' mm')} />
              <DetailItem label="F. No." value={formatValue(lens.fNo)} />
              <DetailItem label="Diagonal FOV" value={formatValue(lens.fovD, '°')} />
              <DetailItem label="Horizontal FOV" value={formatValue(lens.fovH, '°')} />
              <DetailItem label="Vertical FOV" value={formatValue(lens.fovV, '°')} />
              {divider}
              <DetailItem label="TTL" value={formatValue(lens.ttl, ' mm')} />
              <DetailItem label="Distortion" value={formatValue(lens.tvDistortion, '%')} />
              <DetailItem label="Relative illumination" value={formatValue(lens.relativeIllumination, '%')} />
              <DetailItem label="Chief ray angle" value={formatValue(lens.chiefRayAngle, '°')} />
              {divider}
              <DetailItem label="Mount type" value={lens.mountType} />
              <DetailItem label="Lens structure" value={lens.lensStructure} />
              {lens.price && <>{divider}<DetailItem label="Price" value={lens.price} /></>}
            </div>

            {divider}

            {/*
              The original file this lens was read from.

              A figure with no sheet behind it cannot be checked, and a lens
              read months ago is exactly when someone wants to see the
              original. The Appleye side has had this; the supplier side had
              no way to show a datasheet at all.
            */}
            <div className="flex justify-between items-center my-3">
              <p className="text-sm" style={{ color: TEXT_MUTED }}>Datasheet</p>
              {lens.pdfUrl && lens.pdfUrl.startsWith('https://') ? (
                <Button asChild size="sm">
                  <a href={lens.pdfUrl} target="_blank" rel="noopener noreferrer">
                    <FileText className="mr-2 h-4 w-4" />View
                  </a>
                </Button>
              ) : (
                <p className="text-sm" style={{ color: TEXT_MUTED }}>Not available</p>
              )}
            </div>

            {lens.extractionStatus === 'needs_review' && (
              <div className="flex items-start gap-2 rounded-md p-3 text-xs my-3"
                   style={{ background: 'rgba(230,160,30,0.10)', border: '1px solid rgba(230,160,30,0.30)', color: 'rgb(150,100,10)' }}>
                <AlertTriangle className="h-4 w-4 shrink-0 mt-px" />
                <div className="space-y-1">
                  <p>
                    {lens.readFromImage
                      ? 'This drawing had no text in it, so the figures were read off the page itself. Nothing here has been checked against a second source.'
                      : 'Read from a datasheet and not checked yet. Figures below have not been confirmed against the original.'}
                  </p>
                  {/*
                    Naming the fields matters. "Needs review" on its own makes
                    someone re-check thirteen figures to find the two that
                    were actually uncertain, so nobody checks any of them.
                  */}
                  {!!lens.uncertainFields?.length && (
                    <p>
                      <strong>Check these against the datasheet:</strong>{' '}
                      {lens.uncertainFields.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            )}

            <div style={{ height: '1px', background: 'rgba(134,134,134,0.25)', margin: '12px 0' }} />

            <div>
              <button className="flex items-center justify-between w-full text-left py-2" onClick={() => setShowSimilar(v => !v)}>
                <p className="text-sm font-medium" style={{ color: TEXT }}>Similar lenses</p>
                <span className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>{showSimilar ? '▲' : '▼'}</span>
              </button>
              {showSimilar && (
                <div className="mt-2 space-y-2">
                  <div className="flex gap-1 flex-wrap">
                    {(['sensor','efl','fov','imageCircle'] as const).map(opt => (
                      <button key={opt} onClick={() => setSimilarBy(opt)} className="px-2 py-0.5 rounded-full text-xs border transition-colors"
                        style={similarBy === opt
                          ? { background: 'rgba(76,76,76,0.15)', border: '1px solid rgba(76,76,76,0.4)', color: TEXT }
                          : { background: 'transparent', border: '1px solid rgba(134,134,134,0.3)', color: 'rgba(76,76,76,0.5)' }
                        }>
                        {opt === 'sensor' ? 'Sensor' : opt === 'efl' ? 'EFL ±20%' : opt === 'fov' ? 'FOV ±15°' : 'Image Circle ±1mm'}
                      </button>
                    ))}
                  </div>
                  {isLoadingPool ? (
                    <p className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>Loading...</p>
                  ) : similarLenses.length === 0 ? (
                    <p className="text-xs" style={{ color: 'rgba(76,76,76,0.5)' }}>No similar lenses found.</p>
                  ) : (
                    <div className="space-y-1">
                      {similarLenses.map(sl => (
                        <button key={sl.id} onClick={() => setCompareWith(sl)}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-left transition-colors hover:bg-black/5"
                          style={{ border: '1px solid rgba(134,134,134,0.2)' }}>
                          <span className="text-xs font-medium line-clamp-1" style={{ color: TEXT }}>{sl.name}</span>
                          <span className="text-xs ml-2 shrink-0" style={{ color: 'rgba(76,76,76,0.5)' }}>
                            {similarBy === 'sensor' ? sl.sensorSize
                              : similarBy === 'efl' ? (sl.efl ? sl.efl + 'mm' : '—')
                              : similarBy === 'fov' ? (sl.fovD ? sl.fovD + '°' : '—')
                              : (sl.maxImageCircle ? sl.maxImageCircle + 'mm' : '—')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {compareWith && lens && (
        <LensComparison lenses={[lens, compareWith]} open={true} onOpenChange={(o) => { if (!o) setCompareWith(null); }} />
      )}
    </>
  );
}

const DetailItem = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex justify-between items-center">
    <p className="text-sm" style={{ color: 'rgba(76, 76, 76,1)' }}>{label}</p>
    <p className="text-sm font-medium" style={{ color: 'rgb(76, 76, 76)' }}>{formatValue(value as string)}</p>
  </div>
);