import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { CalendarVisibility } from '../../../zero/types.js';

// ── Another user's calendar (/calls/user) ──

/** `/calls/user`. Key order is the mount order. */
export const user = route('/user', {
  /**
   * Another user's calls between `from` and `to` (ISO dates): busy slots only when their calendar
   * is private, the calls with their titles when it is public.
   */
  scheduled: {
    method: 'GET',
    path: '/:userId/scheduled',
    params: z.object({ userId: z.string().min(1) }),
    query: z.object({ from: z.string().optional(), to: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      calendarVisibility: z.enum(CalendarVisibility),
      calls: z.array(z.record(z.string(), z.unknown())),
    }),
  },
  /** Who is on a call of another user's calendar (refused when that calendar is private). */
  scheduledParticipants: {
    method: 'GET',
    path: '/:userId/scheduled/:callId/participants',
    params: z.object({ userId: z.string().min(1), callId: z.string().min(1) }),
    response: z.object({ success: z.literal(true), participantIds: z.array(z.string()) }),
  },
});
