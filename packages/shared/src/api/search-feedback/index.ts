import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// Search feedback (dashboard login). Posting is rate limited (searchFeedbackLimiter).

/** `/search-feedback`: posting feedback, and where it is posted. */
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
  /**
   * Posts feedback from Cmd+K or the search results page: `query` and/or `feedback`, `source`
   * (`cmdk` | `search_results`), optional `filters` and `sort`. The handler checks the fields
   * itself (its own 400s); 403 for guests, 409 when no feedback target is set up.
   */
  submit: {
    method: 'POST',
    path: '',
    body: z.object({
      query: z.unknown().optional(),
      feedback: z.unknown().optional(),
      source: z.unknown().optional(),
      filters: z.unknown().optional(),
      sort: z.unknown().optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
});
