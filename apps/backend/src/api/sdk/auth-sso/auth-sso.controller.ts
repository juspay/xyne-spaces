// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * The SDK's Xyne SSO device flow, as plain functions. It was served at `/api/sdk/auth/sso`
//  * (typed routes, mounted only when the SDK was enabled); no HTTP route serves it any more.
//  * Each function answers what its route answered, and refuses with the same `ContractError`
//  * (RFC 8628's `{ error, message }`). The routes' request checks are kept as the schemas below;
//  * their per-IP rate limits (`sdkSsoInitLimiter`, `sdkSsoPollLimiter`, `sdkSsoRefreshLimiter`)
//  * stay in `middleware/rateLimiters.ts` for whatever serves this next.
//  *
//  * On approval the SDK receives the user's session — the value of the
//  * `xyne_ws_<workspaceId>_token` cookie the dashboard sets on login — which
//  * `/api/sdk` then authenticates with the ordinary `authMiddleware`. The
//  * session is returned in the poll body only; no cookie is set, so a poll made
//  * from the Spaces origin never disturbs the dashboard's own cookies.
//  *
//  * A client that sends `refresh: true` to `/init` also gets a refresh token from
//  * the poll, which `/refresh` trades for a new session (and a new refresh
//  * token) for as long as a browser login lasts.
//  *
//  * Endpoints (as they were served):
//  * - POST /api/sdk/auth/sso/init     - Initiate device flow (no auth required, rate limited)
//  * - POST /api/sdk/auth/sso/poll     - Poll for authorization result (no auth required, rate limited)
//  * - GET  /api/sdk/auth/sso/consent  - Redirects to the dashboard consent page
//  * - GET  /api/sdk/auth/sso/status   - Get device auth status by user_code (session auth)
//  * - POST /api/sdk/auth/sso/approve  - Approve/deny authorization (session auth)
//  * - POST /api/sdk/auth/sso/refresh  - Trade a refresh token for a new session (no auth required, rate limited)
//  * - POST /api/sdk/auth/sso/logout   - End the session a refresh token renews (no auth required, rate limited)
//  */
//
// import { z } from 'zod';
// import { UserStatus } from '@xyne/shared';
// import { sdkSsoService } from '@/services/sdkSsoService';
// import { jwtService } from '@/services/jwtService';
// import { config } from '@/config/env';
// import { logger } from '@/utils/logger';
// import { db } from '@/database/client';
// import { ContractError } from '@/framework/api';
//
// const statusRequestSchema = z.object({
//   userCode: z.string().min(1, 'userCode is required'),
// });
//
// const approveRequestSchema = z.object({
//   userCode: z.string().min(1, 'userCode is required'),
//   approved: z.boolean(),
// });
//
// /** Name of the per-workspace session cookie `authMiddleware` reads. */
// const sessionCookieName = (workspaceId: string): string => `xyne_ws_${workspaceId}_token`;
//
// /** The poll's body, as its route checked it. */
// const pollRequestSchema = z.object({ deviceCode: z.string().min(1, 'deviceCode is required') });
//
// /** A refresh token, as the poll (with `refresh: true` at init) or the last refresh issued it. */
// const refreshTokenSchema = z.object({ refreshToken: z.string().min(1, 'refreshToken is required') });
//
// /** Who asked, shown on the consent page and recorded with a refresh session. */
// export interface SdkSsoOrigin {
//   readonly ip?: string | null;
//   readonly userAgent?: string | null;
// }
//
// /** A body that breaks its contract: RFC 8628's `invalid_request`, with the first issue's message. */
// export function invalidRequest(issues: readonly { message?: string }[]): ContractError {
//   return new ContractError(400, {
//     error: 'invalid_request',
//     message: issues[0]?.message ?? 'Invalid request',
//   });
// }
//
// /** Parse `body` with `schema`, refusing as `invalidRequest` would. */
// function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
//   const parsed = schema.safeParse(body);
//   if (!parsed.success) throw invalidRequest(parsed.error.issues);
//   return parsed.data;
// }
//
// /**
//  * GET /api/sdk/auth/sso/consent
//  * Where the browser was redirected: the dashboard consent page, which handles login and consent.
//  */
// export function sdkSsoConsentUrl(query: { user_code?: unknown }): string {
//   const userCode = query.user_code;
//
//   if (typeof userCode !== 'string' || !userCode) {
//     throw new ContractError(400, {
//       error: 'invalid_request',
//       message: 'user_code is required',
//     });
//   }
//
//   return `${config.frontendUrl}/sdk-sso/authorize?user_code=${encodeURIComponent(userCode)}`;
// }
//
// /**
//  * POST /api/sdk/auth/sso/init
//  * Initiate the device authorization flow.
//  * No authentication required - this is called by the SDK before user logs in.
//  */
// export async function sdkSsoInit(body: { refresh?: unknown }, { ip, userAgent }: SdkSsoOrigin = {}) {
//   try {
//     // The consent URL is served by the backend, so it is built on backendUrl.
//     // Where the request came from is shown on the consent page, so the person
//     // approving can tell a request of their own from one sent to them.
//     const result = await sdkSsoService.initiateDeviceFlow(
//       config.backendUrl,
//       { ip: ip ?? null, userAgent: userAgent ?? null },
//       { refresh: body.refresh === true },
//     );
//
//     return {
//       device_code: result.deviceCode,
//       user_code: result.userCode,
//       verification_url: result.verificationUrl,
//       verification_url_complete: result.verificationUrlComplete,
//       expires_in: result.expiresIn,
//       interval: result.interval,
//     };
//   } catch (error) {
//     logger.error('[SDK-SSO] Error initiating device flow:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to initiate device flow',
//     });
//   }
// }
//
// /**
//  * POST /api/sdk/auth/sso/poll
//  * Poll for the authorization result.
//  * No authentication required - SDK polls with the device_code.
//  */
// export async function sdkSsoPoll(rawBody: unknown, { ip, userAgent }: SdkSsoOrigin = {}) {
//   const body = parseBody(pollRequestSchema, rawBody);
//   let result: Awaited<ReturnType<typeof sdkSsoService.pollForAuthorization>>;
//   try {
//     result = await sdkSsoService.pollForAuthorization(body.deviceCode);
//   } catch (error) {
//     logger.error('[SDK-SSO] Error polling for authorization:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to check authorization status',
//     });
//   }
//
//   switch (result.status) {
//     case 'pending':
//       // RFC 8628: Return 400 with authorization_pending error
//       throw new ContractError(400, {
//         error: 'authorization_pending',
//         message: 'The authorization request is still pending.',
//       });
//
//     case 'approved': {
//       const session = result.session;
//       if (!session) {
//         logger.error('[SDK-SSO] Approved request has no session');
//         throw new ContractError(500, {
//           error: 'server_error',
//           message: 'Failed to check authorization status',
//         });
//       }
//
//       let grant = null;
//       if (result.refresh) {
//         try {
//           grant = await sdkSsoService.startRefreshSession(session, {
//             ip: ip ?? null,
//             userAgent: userAgent ?? null,
//           });
//         } catch (error) {
//           logger.error('[SDK-SSO] Could not start a refresh session; issuing the session alone:', error);
//         }
//       }
//
//       // With a refresh session, its own access token (carrying the session's `sid`)
//       // replaces the one minted at approval.
//       return {
//         status: 'approved' as const,
//         cookie: { name: sessionCookieName(session.workspaceId), value: grant?.token ?? session.token },
//         expires_at: grant?.expiresAt ?? session.expiresAt,
//         user_id: session.userId,
//         workspace_id: session.workspaceId,
//         ...(grant
//           ? { refresh_token: grant.refreshToken, refresh_expires_at: grant.refreshExpiresAt }
//           : {}),
//       };
//     }
//
//     case 'denied':
//       throw new ContractError(400, {
//         error: 'access_denied',
//         message: 'The user denied the authorization request.',
//       });
//
//     case 'expired':
//       throw new ContractError(400, {
//         error: 'expired_token',
//         message: 'The device code has expired. Please start a new authorization flow.',
//       });
//
//     default:
//       throw new ContractError(400, {
//         error: 'invalid_request',
//         message: 'Unknown authorization status.',
//       });
//   }
// }
//
// /**
//  * POST /api/sdk/auth/sso/refresh
//  * Trade a refresh token for a new session and a new refresh token.
//  * No authentication required - the refresh token is the credential.
//  */
// export async function sdkSsoRefresh(rawBody: unknown) {
//   const body = parseBody(refreshTokenSchema, rawBody);
//   let result: Awaited<ReturnType<typeof sdkSsoService.refresh>>;
//   try {
//     result = await sdkSsoService.refresh(body.refreshToken);
//   } catch (error) {
//     logger.error('[SDK-SSO] Error refreshing session:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to refresh the session',
//     });
//   }
//
//   switch (result.status) {
//     case 'refreshed': {
//       const { session } = result;
//       return {
//         cookie: { name: sessionCookieName(session.workspaceId), value: session.token },
//         expires_at: session.expiresAt,
//         user_id: session.userId,
//         workspace_id: session.workspaceId,
//         refresh_token: session.refreshToken,
//         refresh_expires_at: session.refreshExpiresAt,
//       };
//     }
//
//     case 'busy':
//       throw new ContractError(503, {
//         error: 'temporarily_unavailable',
//         message: 'A refresh with this token is already in progress. Retry shortly.',
//       });
//
//     default:
//       throw new ContractError(400, {
//         error: 'invalid_grant',
//         message: 'The refresh token is invalid, expired or revoked. Sign in again.',
//       });
//   }
// }
//
// /**
//  * POST /api/sdk/auth/sso/logout
//  * End the session a refresh token renews. Idempotent: an unknown or already
//  * revoked token also succeeds (the route answered 204).
//  */
// export async function sdkSsoLogout(rawBody: unknown): Promise<void> {
//   const body = parseBody(refreshTokenSchema, rawBody);
//   try {
//     await sdkSsoService.revokeRefreshToken(body.refreshToken);
//   } catch (error) {
//     logger.error('[SDK-SSO] Error signing out:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to sign out',
//     });
//   }
// }
//
// /**
//  * GET /api/sdk/auth/sso/status
//  * Get the status of a device authorization request.
//  * Requires user session - used by the consent page to display request info.
//  */
// export async function sdkSsoStatus(query: { userCode?: unknown }) {
//   try {
//     const { userCode } = statusRequestSchema.parse(query);
//
//     const authRequest = await sdkSsoService.getDeviceAuthByUserCode(userCode);
//
//     if (!authRequest) {
//       throw new ContractError(404, {
//         error: 'not_found',
//         message: 'Authorization request not found or expired.',
//       });
//     }
//
//     return {
//       status: authRequest.status,
//       user_code: authRequest.userCode,
//       created_at: authRequest.createdAt,
//       requested_from: {
//         ip: authRequest.origin?.ip ?? null,
//         user_agent: authRequest.origin?.userAgent ?? null,
//       },
//       // How long an approved sign-in lasts, so the consent page need not
//       // guess: as long as a browser login for a client that renews sessions,
//       // otherwise as long as the session JWT
//       session_expires_in: authRequest.refresh
//         ? config.session.expiryDays * 24 * 60 * 60
//         : config.jwt.expirationSeconds,
//     };
//   } catch (error) {
//     if (error instanceof ContractError) throw error;
//     if (error instanceof z.ZodError) {
//       throw new ContractError(400, {
//         error: 'invalid_request',
//         message: error.issues[0].message,
//       });
//     }
//     logger.error('[SDK-SSO] Error getting authorization status:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to get authorization status',
//     });
//   }
// }
//
// /**
//  * POST /api/sdk/auth/sso/approve
//  * Approve or deny the authorization request.
//  * Requires user session - called by the consent page after user decision.
//  */
// export async function sdkSsoApprove(body: unknown, user: { readonly id: string }) {
//   try {
//     const { userCode, approved } = approveRequestSchema.parse(body);
//
//     const authRequest = await sdkSsoService.getDeviceAuthByUserCode(userCode);
//     if (!authRequest) {
//       throw new ContractError(404, {
//         error: 'not_found',
//         message: 'Authorization request not found or expired.',
//       });
//     }
//
//     if (authRequest.status !== 'pending') {
//       throw new ContractError(400, {
//         error: 'invalid_request',
//         message: 'Authorization request has already been processed.',
//       });
//     }
//
//     let session = null;
//
//     if (approved) {
//       // The approving user's own row, in the workspace they are signed in
//       // to. Re-read so a user who has left or been deactivated is refused
//       // here, rather than issued a session `authMiddleware` would reject.
//       const targetUser = await db.user.findFirst({
//         where: { id: user.id, leftAt: null, status: UserStatus.ACTIVE },
//         select: {
//           id: true,
//           email: true,
//           name: true,
//           picture: true,
//           workspaceId: true,
//           orgMemberId: true,
//         },
//       });
//
//       if (!targetUser?.workspaceId) {
//         throw new ContractError(403, {
//           error: 'access_denied',
//           message: 'Your account is not active in this workspace.',
//         });
//       }
//
//       // The same session JWT login issues, so `authMiddleware` accepts it
//       const token = jwtService.generateToken({
//         sub: targetUser.id,
//         email: targetUser.email,
//         name: targetUser.name,
//         picture: targetUser.picture || undefined,
//         workspaceId: targetUser.workspaceId,
//         memberId: targetUser.orgMemberId,
//       });
//       const exp = jwtService.decodeToken(token)?.exp;
//
//       session = {
//         userId: targetUser.id,
//         workspaceId: targetUser.workspaceId,
//         token,
//         expiresAt: exp ? exp * 1000 : Date.now() + config.jwt.expirationSeconds * 1000,
//       };
//     }
//
//     const success = await sdkSsoService.approveOrDeny(userCode, session);
//
//     if (!success) {
//       throw new ContractError(400, {
//         error: 'invalid_request',
//         message: 'Failed to process authorization request.',
//       });
//     }
//
//     return {
//       success: true as const,
//       status: approved ? ('approved' as const) : ('denied' as const),
//     };
//   } catch (error) {
//     if (error instanceof ContractError) throw error;
//     if (error instanceof z.ZodError) {
//       throw new ContractError(400, {
//         error: 'invalid_request',
//         message: error.issues[0].message,
//       });
//     }
//     logger.error('[SDK-SSO] Error processing authorization:', error);
//     throw new ContractError(500, {
//       error: 'server_error',
//       message: 'Failed to process authorization',
//     });
//   }
// }
