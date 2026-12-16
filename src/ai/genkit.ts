import {genkit} from 'genkit';
import {vertexAI} from '@genkit-ai/google-genai';

/*
 * Vertex, in this project, not the public Gemini endpoint.
 *
 * The API-key plugin was a second billing route and a second secret, outside
 * the budget and quota set on this project, and it sent datasheets through an
 * endpoint that is not covered by the Vertex data terms. Vertex uses the
 * running service account, so there is no key to leak or rotate.
 *
 * europe-west4 to match the RFQ agent's vision reading: same project, same
 * region, one place to watch the spend.
 *
 * The model name is worth re-checking before relying on it. gemini-2.5-flash
 * was deprecated on 1 December 2026 and vanished from Vertex with a 404, so
 * these names do not stay valid for long. The extraction function walks a
 * list of candidates for that reason; this one is pinned, so if it starts
 * failing the model name is the first thing to look at.
 */
export const ai = genkit({
  plugins: [
    vertexAI({
      location: process.env.VERTEX_LOCATION ?? 'europe-west4',
    }),
  ],
  model: process.env.VERTEX_MODEL ?? 'vertexai/gemini-3.8-flash',
});
