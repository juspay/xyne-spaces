import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

// ─── AI helpers (/ai/...): dashboard login. ─────────────────────────────────────────────
// One LLM call each on the org's LiteLLM account. A broken body answers 400 `{ error }` with
// the field's message, as before.

/** `/ai`: ticket titles and desk-composer rewrites. Key order is the mount order. */
export const ai = route('/ai', {
  /** A ticket title and type from its description. */
  generateTitle: {
    method: 'POST',
    path: '/generate-title',
    // `description` is an UnreadableString: the controller checks it on its visible length.
    body: z.object({
      description: unreadableString().optional(),
      maxLength: z.number().int().positive().optional(),
    }),
    sourceToDerived: { description: { textLength: derive.textLength } },
    // The title is sealed: the backend never reads it; it goes out re-encrypted for the caller.
    response: z.object({ title: unreadableString(), ticketType: z.string() }),
  },
  /** The desk composer's rewrite: `query` is the whole prompt, built by the dashboard. */
  rewriteEmail: {
    method: 'POST',
    path: '/rewrite-email',
    body: z.object({
      query: z.string({ message: 'query is required and must be a string' }).trim().min(1, 'query cannot be empty'),
    }),
    // Sealed: the backend never reads the rewrite; it goes out re-encrypted for the caller.
    response: z.object({ rewrittenText: unreadableString() }),
  },
});
