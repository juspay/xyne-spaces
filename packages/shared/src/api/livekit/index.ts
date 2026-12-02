import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── LiveKit server webhooks (/livekit/...): no login, the LiveKit token in Authorization signs
// the body exactly as sent (the controller reads the raw bytes). Refusals are `{ error }`.

/** `/livekit`. */
export const livekit = route('/livekit', {
  /** A room, participant, track or egress event from the LiveKit server. */
  webhook: {
    method: 'POST',
    path: '/webhook',
    response: z.object({ success: z.literal(true) }),
  },
});
