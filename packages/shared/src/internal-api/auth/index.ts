import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Org-member login (/internal/auth): `x-internal-service-secret` login. ───────────────────
// Refusals: 400 `{ error: 'Bad Request', message }`, 503 `{ error: 'Service Unavailable' }`.

/** `/auth`. Key order is the mount order. */
export const auth = route('/auth', {
  /**
   * Checks an active org member's `email` / `password` (the handler checks the body itself):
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
