import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// CSAT (customer satisfaction) for a ticket. The form and its submit are public pages reached from
// an email link: the signed per-ticket `token` is the only credential (checked by the controller),
// and every answer, errors included, is an HTML page. External systems post ratings with an API
// key instead.

const ticketId = z.object({ ticketId: z.string().min(1) });

/** `/csat`. Key order is the mount order (`/external/:ticketId` before `/:ticketId`). */
export const csat = route('/csat', {
  // DISABLED (finding R-spec-contract-0d4ed5-5): one shared key rates tickets in every workspace. Re-enable once the key is per workspace and a ticket of another workspace is refused.
  // /** Records a rating from an external system (X-Api-Key). `score` is optional, 1..CSAT_MAX_SCORE. */
  // recordExternal: {
  //   method: 'POST',
  //   path: '/external/:ticketId',
  //   params: ticketId,
  //   body: z.object({ rating: z.unknown().optional(), score: z.unknown().optional(), comment: z.unknown().optional() }),
  //   response: z.object({ success: z.literal(true) }),
  // },
  /** The star-rating form (never records anything: an email link scanner may prefetch it). */
  form: {
    method: 'GET',
    path: '/:ticketId',
    params: ticketId,
    query: z.object({ token: z.string().optional(), rating: z.string().optional() }),
    html: true,
    response: z.never(),
  },
  /** The form's submit: the only place a rating is recorded (a form post: token, score, comment). */
  record: {
    method: 'POST',
    path: '/:ticketId',
    params: ticketId,
    body: z.object({ token: z.unknown().optional(), score: z.unknown().optional(), comment: z.unknown().optional() }),
    html: true,
    response: z.never(),
  },
});
