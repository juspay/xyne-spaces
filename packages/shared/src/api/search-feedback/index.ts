import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// Search feedback (dashboard login). Posting feedback stays untyped: it has a rate limiter.

/** `/search-feedback`: where feedback is posted. Posting itself is untyped (rate limited). */
export const searchFeedback = route('/search-feedback', {
  /**
 * Where the caller's feedback would be posted, for the form's "Posts to #x and tags @y" line.
 * `enabled: false` hides the feedback buttons; the names are null outside the target's workspace.
 */
  target: {
    method: 'GET',
    path: '/target',
    response: z.object({
      success: z.boolean(),
      data: z.object({ enabled: z.boolean(), channelName: z.string().nullable(), groupHandle: z.string().nullable() }),
    }),
  },
});
