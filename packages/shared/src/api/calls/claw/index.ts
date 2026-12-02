import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Calls for Claw (/calls/claw): the transcript ──
// The rest of /calls/claw (the whole calls router) is not moved.

/** `/calls/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * A call's formatted transcript, as JSON (the dashboard's GET /calls/:callId/download-transcript
   * answers it as a text file). It is stored encrypted (object storage); through the transit proxy
   * `transcript` is encrypted for the proxy (encryptAnswer, sealed).
   */
  transcript: {
    method: 'GET',
    path: '/:callId/download-transcript',
    params: z.object({ callId: z.string().min(1) }),
    response: z.object({ transcript: z.string() }),
  },
});
