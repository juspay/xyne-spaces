import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/channels/:channelId/desk`: a desk's batch operations. Key order is the mount order. */
export const desk = route('/:channelId/desk', {
  // A desk's batch operations (dashboard login; desk owner, channel creator or channel admin).
  autoAssignUnassigned: {
    method: 'POST',
    path: '/auto-assign-unassigned',
    params: z.object({ channelId: z.string().min(1) }),
    body: z.object({ from: z.string({ message: 'A date range is required.' }), to: z.string({ message: 'A date range is required.' }) }),
    response: z.object({ status: z.enum(['queued', 'already_running']) }),
  },
});
