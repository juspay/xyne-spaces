import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// `/auth/sso` (sdkAuthSsoRouter), moved out of sdk/: its contracts and its own copies of the schemas.

// Xyne SSO device flow for the SDK (mounted only when the SDK is enabled). The consent page's
// three routes; init, poll, refresh and logout are rate limited and untyped. The handlers check
// the query and body themselves, answering `{ error: 'invalid_request', message }`.

/** `/sdk/auth/sso`: the SSO device flow's consent page routes. */
export const sdkAuthSso = route('/auth/sso', {
  /** Sends the browser to the dashboard's consent page for `user_code`. */
  consent: {
    method: 'GET',
    path: '/consent',
    query: z.object({ user_code: z.string().optional() }),
    redirect: true,
    response: z.never(),
  },
  /** A device authorization request, by its user code, for the consent page (login). */
  status: {
    method: 'GET',
    path: '/status',
    query: z.object({ userCode: z.unknown().optional() }),
    response: z.object({
      status: z.enum(['pending', 'approved', 'denied']),
      user_code: z.string(),
      /** Milliseconds since the epoch. */
      created_at: z.number(),
      requested_from: z.object({ ip: z.string().nullable(), user_agent: z.string().nullable() }),
      /** Seconds an approved sign-in lasts. */
      session_expires_in: z.number(),
    }),
  },
  /** Approves (issues the caller's session to the SDK) or denies a pending request (login). */
  approve: {
    method: 'POST',
    path: '/approve',
    body: z.object({ userCode: z.unknown().optional(), approved: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), status: z.enum(['approved', 'denied']) }),
  },
});
