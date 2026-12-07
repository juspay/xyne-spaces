import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/user-assignment-state`: assignment availability. Key order is the mount order. */
export const userAssignmentState = route('/user-assignment-state', {
  // The caller's availability for ticket assignment (dashboard login). The body is checked by the
// controller, as before (its messages are shown to the user).
  toggle: {
    method: 'POST',
    path: '/toggle',
    body: z.object({ isUnavailable: z.unknown().optional(), unavailableUntil: z.unknown().optional(), reassignExistingTickets: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      /** Set when the caller was made unavailable. */
      unavailableUntil: z.number().optional(),
      reassignExistingTickets: z.boolean().optional(),
      userGroupIds: z.array(z.string()),
      groupCount: z.number(),
    }),
  },
});
