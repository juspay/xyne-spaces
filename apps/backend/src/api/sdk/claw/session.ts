// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * How an SDK call reaches claw-auth as its caller.
//  *
//  * claw-auth never verifies a Spaces JWT itself: `requireAuth` forwards the
//  * request's Cookie header to Spaces `/api/auth/me`, which reads
//  * `xyne_last_workspace` and then `xyne_ws_<workspaceId>_token`. An SDK caller
//  * already holds that same session JWT, as a Bearer header or as the cookie, so
//  * the cookie is rebuilt from it. claw-auth then sees the user's ordinary
//  * browser session: it passes `requireAuth`, the cookie-only `requireUserAuth`
//  * and `requireNoAccessToken`, and every claw ACL runs as the real user. No S2S
//  * key is sent and no identity header is trusted.
//  */
//
// import type { Request } from 'express';
// import { isGuestToken } from '@/apps/core/guestToken';
// import { bearerToken } from '@/middleware/bearerToken';
// import { SdkApiError } from '../errors';
//
// export interface ClawSession {
//   /** `xyne_last_workspace=<ws>; xyne_ws_<ws>_token=<jwt>` */
//   readonly cookie: string;
//   readonly workspaceId: string;
// }
//
// /**
//  * The caller's session as a claw-auth cookie, built from the token the login verified
//  * (`req.authToken`: a session Bearer, or else the workspace cookie). Never the request's own
//  * Cookie header, which can belong to another session than the one that authenticated.
//  */
// export function clawSession(req: Request): ClawSession {
//   const user = req.user;
//   if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//
//   const header = bearerToken(req);
//   // An app guest is a Spaces identity scoped to one app, not a Claw user.
//   if (header && isGuestToken(header)) {
//     throw new SdkApiError('forbidden', 'Claw is not available to app guest sessions.');
//   }
//
//   const cookie = sessionCookie(req);
//   if (!cookie) throw new SdkApiError('unauthenticated', 'No Spaces session to act as.');
//   return { cookie, workspaceId: user.workspaceId };
// }
//
// /**
//  * The cookie claw-auth reads a Spaces session from, for the session the login verified
//  * (`req.authToken`, in its own workspace), or undefined when the caller has none (an app guest).
//  */
// export function sessionCookie(req: Request): string | undefined {
//   const workspaceId = req.user?.workspaceId;
//   const token = req.authToken;
//   if (!token || !workspaceId) return undefined;
//   return `xyne_last_workspace=${workspaceId}; xyne_ws_${workspaceId}_token=${token}`;
// }
