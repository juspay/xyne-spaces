import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── SAM service callbacks (/sam/...): the SAM login (`Authorization: Basic <SAM_API_KEY>`).

/** `/sam`. */
export const sam = route('/sam', {
  /** A meeting transcript from SAM (Pragati), accepted (202) and inserted into Vespa in the background. */
  transcript: {
    method: 'POST',
    path: '/transcript',
    // Checked by the handler (its own 400 `{ error: 'Invalid input', details }` with zod's flatten()).
    body: z.unknown(),
    response: z.object({ success: z.literal(true), message: z.string(), docId: z.string() }),
  },
});
