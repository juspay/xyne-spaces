/**
 * How an SDK call reaches claw-auth as its caller.
 *
 * claw-auth names a signed-in user only by a Claw session token (claw/sessionToken.ts): the
 * dashboard's browser sends it in its `xyne_claw_<ws>_token` cookie, and the backend in
 * `x-xyne-claw-session`. It never reads a Spaces session cookie. An SDK caller holds a Spaces
 * session JWT (as a Bearer header or the cookie), so the relay mints a Claw session token for that
 * session, lasting as long as the JWT has left, and sends it as the backend's own calls do. claw-auth
 * checks it with Spaces (`/api/auth/me`), and every Claw ACL runs as the real user.
 *
 * This names the user only. What the user approved (a run, opening history or saved texts, a tool
 * call) is proved by the client's own device signature, which the relay passes through unread
 * (proxy.ts); claw-auth hands it to its data plane, which checks it.
 */

import type { Request } from 'express';
import { isGuestToken } from '@/apps/core/guestToken';
import { bearerToken } from '@/middleware/bearerToken';
import { clawSessionHeaderForToken } from '@/services/accessTokenService';
import { SdkApiError } from '../errors';

export interface ClawSession {
  /** `{ 'x-xyne-claw-session': <token> }` */
  readonly headers: Record<string, string>;
  readonly workspaceId: string;
}

/**
 * The caller's session as claw-auth takes it, built from the token the login verified
 * (`req.authToken`: a session Bearer, or else the workspace cookie). Never the request's own
 * Cookie header, which can belong to another session than the one that authenticated.
 */
export function clawSession(req: Request): ClawSession {
  const user = req.user;
  if (!user) throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');

  const header = bearerToken(req);
  // An app guest is a Spaces identity scoped to one app, not a Claw user.
  if (header && isGuestToken(header)) {
    throw new SdkApiError('forbidden', 'Claw is not available to app guest sessions.');
  }

  const token = req.authToken;
  if (!token) throw new SdkApiError('unauthenticated', 'No Spaces session to act as.');
  const headers = clawSessionHeaderForToken(token, user.workspaceId);
  if (Object.keys(headers).length === 0) {
    // A session approved without a refresh session has no auth session for Claw to name.
    throw new SdkApiError('forbidden', 'This sign-in cannot use Claw. Sign in again with a current @xyne/spaces-sdk.');
  }
  return { headers, workspaceId: user.workspaceId };
}
