import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Org-member login (/internal/auth): the `mtls-service` login. ───────────────────
// Refusals: 400 `{ error: 'Bad Request' | 'SEALED_PASSWORD_UNREADABLE', message }`, 503 `{ error: 'Service Unavailable' }`.

/** `/auth`. Key order is the mount order. */
export const auth = route('/auth', {
  /**
   * Checks an active org member's `email` / `sealedPassword`, or `password` from an older mTLS
   * service (the handler checks the body itself):
   * `{ success: true, user }`, or `{ success: false }` for any failed login.
   */
  emailLogin: {
    method: 'POST',
    path: '/email/login',
    body: z.unknown(),
    response: z.object({
      success: z.boolean(),
      user: z
        .object({
          email: z.string(),
          name: z.string(),
          orgId: z.string(),
          orgName: z.string(),
          orgRole: z.string(),
          memberId: z.string(),
        })
        .optional(),
    }),
  },
});
