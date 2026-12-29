import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { OrgRole } from '../../enums.js';

// ─── Org members (/internal/org-members): `x-internal-service-secret` login. ─────────────────
// Refusals: 400 `{ error: 'Bad Request', message }` or the default validation error, 503 `{ error: 'Service Unavailable' }`.

/** `/org-members`. Key order is the mount order. */
export const orgMembers = route('/org-members', {
  /** The people of one org, those who left included (`isActive` false). Bots are left out. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      orgId: z.string().min(1),
      /** Part of the email or name, any letter case. */
      search: z.string().trim().optional(),
      /** One or more org roles, comma-separated. */
      role: z.string().transform((roles) => roles.split(',')).pipe(z.array(z.enum(OrgRole))).optional(),
      memberId: z.string().min(1).optional(),
      page: z.coerce.number().int().min(1).default(1),
      /** Capped at 200. */
      limit: z.coerce.number().int().min(1).default(50).transform((limit) => Math.min(limit, 200)),
    }),
    response: z.object({
      data: z.array(z.object({
        memberId: z.string(),
        email: z.string(),
        name: z.string().optional(),
        orgRole: z.string(),
        isActive: z.boolean(),
      })),
      meta: z.object({ total: z.number(), page: z.number(), limit: z.number() }),
    }),
  },
  /**
   * Whether `email` belongs to an active organization member (the handler checks `email` itself). With the three
   * identity params, an active member's answer also says whether that provider login is theirs (`identity`).
   * As at the login, only `providerUserId` decides that. `provider` is informational.
   */
  check: {
    method: 'GET',
    path: '/check',
    query: z.object({
      email: z.unknown().optional(),
      provider: z.enum(['GOOGLE', 'MICROSOFT']).optional(),
      providerUserId: z.string().min(1).optional(),
      emailVerified: z.enum(['true', 'false']).optional(),
    }).refine(
      (q) => new Set([q.provider, q.providerUserId, q.emailVerified].map((value) => value === undefined)).size === 1,
      'provider, providerUserId and emailVerified must be sent together',
    ),
    response: z.object({
      isActiveMember: z.boolean(),
      memberId: z.string().optional(),
      orgId: z.string().optional(),
      orgName: z.string().optional(),
      orgRole: z.string().optional(),
      name: z.string().optional(),
      identity: z.enum(['ok', 'email_not_verified', 'provider_mismatch']).optional(),
    }),
  },
  /** People who left or were deactivated since `since` (ISO date, at most 181 days back) and are not active anywhere now. */
  deactivated: {
    method: 'GET',
    path: '/deactivated',
    query: z.object({ since: z.unknown().optional() }),
    response: z.object({
      members: z.array(z.object({ email: z.string(), memberId: z.string().optional() })),
      /** For the mTLS versions before `members`. */
      emails: z.array(z.string()),
    }),
  },
});
