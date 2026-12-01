import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Call backgrounds (/calls/backgrounds) ──
// GET /:id/image is not moved: it streams the image.

/** `/calls/backgrounds`. Key order is the mount order. */
export const backgrounds = route('/backgrounds', {
  /** The preset backgrounds of the call background picker (Superposition `call_backgrounds`). */
  list: {
    method: 'GET',
    path: '',
    response: z.object({
      success: z.literal(true),
      backgrounds: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
  },
});
