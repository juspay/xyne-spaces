import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// `/auth/sso` (sdkAuthSsoRouter), moved out of sdk/: its contracts and its own copies of the schemas.

// Xyne SSO device flow for the SDK (mounted only when the SDK is enabled). init, poll, refresh
// and logout need no login (the device code or the refresh token is the credential) and are
// rate limited per IP; consent, status and approve are the consent page's. A request that breaks
// its contract answers 400 `{ error: 'invalid_request', message }`, as RFC 8628 asks.

/** The SDK's session: the dashboard's per-workspace session cookie, by name and value. */
const sessionCookie = z.object({ name: z.string(), value: z.string() });

/** A refresh token, as the poll (with `refresh: true` at init) or the last refresh issued it. */
const refreshTokenBody = z.object({ refreshToken: z.string().min(1, 'refreshToken is required') });

/** `/sdk/auth/sso`: the SSO device flow. */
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
  /**
   * Starts a device flow. `refresh: true` asks for a refresh token with the session (any other
   * value: none). 500 `{ error: 'server_error', message }` when it cannot be started.
   */
  init: {
    method: 'POST',
    path: '/init',
    body: z.object({ refresh: z.unknown().optional() }),
    response: z.object({
      device_code: z.string(),
      user_code: z.string(),
      verification_url: z.string(),
      verification_url_complete: z.string(),
      /** Seconds the device code lasts. */
      expires_in: z.number(),
      /** Seconds to wait between polls. */
      interval: z.number(),
    }),
  },
  /**
   * The device flow's result: the session once approved. Until then 400 with RFC 8628's `error`
   * (`authorization_pending`, `access_denied`, `expired_token`, `invalid_request`) and a `message`.
   */
  poll: {
    method: 'POST',
    path: '/poll',
    body: z.object({ deviceCode: z.string().min(1, 'deviceCode is required') }),
    response: z.object({
      status: z.literal('approved'),
      cookie: sessionCookie,
      /** Milliseconds since the epoch. */
      expires_at: z.number(),
      user_id: z.string(),
      workspace_id: z.string(),
      /** Only when the flow asked for one (`refresh: true`) and it could be issued. */
      refresh_token: z.string().optional(),
      /** Milliseconds since the epoch. */
      refresh_expires_at: z.number().optional(),
    }),
  },
  /**
   * Trades a refresh token for a new session and a new refresh token. 400 `invalid_grant` for a
   * token that is unknown, expired, revoked or reused; 503 `temporarily_unavailable` while
   * another refresh with it is in progress.
   */
  refresh: {
    method: 'POST',
    path: '/refresh',
    body: refreshTokenBody,
    response: z.object({
      cookie: sessionCookie,
      /** Milliseconds since the epoch. */
      expires_at: z.number(),
      user_id: z.string(),
      workspace_id: z.string(),
      refresh_token: z.string(),
      /** Milliseconds since the epoch. */
      refresh_expires_at: z.number(),
    }),
  },
  /** Ends the session a refresh token renews. Answers 204, also for an unknown or revoked token. */
  logout: {
    method: 'POST',
    path: '/logout',
    body: refreshTokenBody,
    response: z.null(),
  },
});
