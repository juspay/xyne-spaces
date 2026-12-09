import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── SCM and CI webhooks (/webhooks/...): no login, each checks its sender's HMAC signature ──
// over the body exactly as sent (the controller reads the raw bytes). Refusals are the
// verifiers' `{ error, message }` and the handlers' `{ success: false, error }`.

/** What the webhook services answer (`{ success, message }`, or the acknowledgement after an error). */
const serviceAnswer = z.record(z.string(), z.unknown());

/** `/webhooks`. Key order is the mount order. */
export const webhooks = route('/webhooks', {
  // Legacy address with no workspace, removed: no tenant is knowable there and it only acknowledged.
  // /** A GitHub event (legacy address, no workspace), signed with X-Hub-Signature-256. */
  // github: {
  //   method: 'POST',
  //   path: '/github',
  //   response: serviceAnswer,
  // },
  /** A GitHub event for a workspace, signed with X-Hub-Signature-256. */
  githubWorkspace: {
    method: 'POST',
    path: '/github/:workspaceId',
    params: z.object({ workspaceId: z.string() }),
    response: serviceAnswer,
  },
  /** A Bitbucket Server event for a workspace, signed with X-Hub-Signature. */
  bitbucket: {
    method: 'POST',
    path: '/bitbucket/:workspaceId',
    params: z.object({ workspaceId: z.string() }),
    response: serviceAnswer,
  },
  /** A Jenkins QA alert, signed with X-Jenkins-Signature. */
  qaAlerts: {
    method: 'POST',
    path: '/qa-alerts',
    response: serviceAnswer,
  },
});
