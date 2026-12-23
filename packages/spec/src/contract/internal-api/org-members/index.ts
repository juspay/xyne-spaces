import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Org members (/internal/org-members): `x-internal-service-secret` login. ─────────────────
// Refusals: 400 `{ error: 'Bad Request', message }`, 503 `{ error: 'Service Unavailable' }`.

/** `/org-members`. Key order is the mount order. */
export const orgMembers = route('/org-members', {
  /** Whether `email` belongs to an active organization member (the handler checks `email` itself). */
  check: {
    method: 'GET',
    path: '/check',
    query: z.object({ email: z.unknown().optional() }),
    response: z.object({
      isActiveMember: z.boolean(),
      memberId: z.string().optional(),
      orgId: z.string().optional(),
      orgName: z.string().optional(),
      orgRole: z.string().optional(),
    }),
  },
  /** People who left or were deactivated since `since` (ISO date, at most 181 days back) and are not active anywhere now. */
  deactivated: {
    method: 'GET',
    path: '/deactivated',
    query: z.object({ since: z.unknown().optional() }),
    response: z.object({ emails: z.array(z.string()) }),
  },
});
