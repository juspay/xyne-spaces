import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Flow UI card actions (/flow): dashboard login. ─────────────────────────────────────────
// Kept out of /apps on purpose: everything under /api/apps goes through the ingress transit
// proxy, which cannot open a reply encrypted for a browser session.

/** `/flow`: a signed-in user's button click on an app's flow card. */
export const flow = route('/flow', {
  /**
   * Runs a flow action: the body is the ActionRequest (checked by the handler, its own 400 with
   * the issues); the answer is the app backend's checked response (or its typed error).
   */
  action: {
    method: 'POST',
    path: '/action',
    body: z.unknown(),
    response: z.record(z.string(), z.unknown()),
  },
});
