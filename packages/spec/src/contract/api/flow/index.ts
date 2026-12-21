import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Flow UI card actions (/flow): dashboard login. ─────────────────────────────────────────
// Kept out of /apps on purpose: everything under /api/apps goes through the ingress transit
// proxy, which cannot open a reply encrypted for a browser session.

/**
 * The ActionRequest's fields (@xyne/shared actionRequestSchema), each loose here: the handler
 * checks them itself (validateActionRequest) and answers a bad one with its own 400
 * (`INVALID_REQUEST` and the issues), not the contract's. `actionId` (string), `type`
 * ('submit' | 'inputChange'), `values` (the card's input values), `context` ({ flowJSON,
 * messageId, conversationId, token? }), `applyToDraft` (boolean), `deviceSignature` (string), `runSignature`
 * (string: the clicking browser's signature for the run a card click starts).
 */
const actionRequestField = z.unknown().optional();
const actionRequestFields = z.object({
  actionId: actionRequestField,
  type: actionRequestField,
  values: actionRequestField,
  context: actionRequestField,
  applyToDraft: actionRequestField,
  deviceSignature: actionRequestField,
  runSignature: actionRequestField,
});

/** `/flow`: a signed-in user's button click on an app's flow card. */
export const flow = route('/flow', {
  /**
   * Runs a flow action: the body is the ActionRequest (checked by the handler, its own 400 with
   * the issues); the answer is the app backend's checked response (or its typed error).
   */
  action: {
    method: 'POST',
    path: '/action',
    body: actionRequestFields,
    response: z.record(z.string(), z.unknown()),
  },
});
