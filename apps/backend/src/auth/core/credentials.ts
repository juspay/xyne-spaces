import type { Request } from 'express';
import jwt from 'jsonwebtoken';

/** The audience of an app's guest token (auth/core/tokens/guestToken.ts). */
export const GUEST_TOKEN_AUDIENCE = 'xyne-spaces-token';
/** The JWT header `typ` of a Claw agent's app token (claw/agentApps.ts). */
export const CLAW_APP_TYP = 'claw-app+jwt';

/**
 * The token of an `Authorization: Bearer <token>` header value, if it has one. The one parser for
 * every login that reads a Bearer (SDK, session on the SDK API, app, Zero), so they always agree
 * on whether there is one.
 */
export function bearerFromHeader(header: string | null | undefined): string | undefined {
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  return token || undefined;
}

/** `bearerFromHeader` of an Express request's Authorization header. */
export function bearerToken(req: Request): string | undefined {
  return bearerFromHeader(req.headers.authorization);
}

/**
 * Whether `token` claims to be a Spaces session JWT (issuer `xyne`, audience `xyne-user`), read
 * unverified, only to decide which login looks at it: the session login verifies it. A Bearer
 * that is anything else (an app's bot token, a gateway's own token) is not the session, so the
 * session login leaves it to the cookie.
 */
export function isSessionJwt(token: string): boolean {
  let claims: unknown;
  try {
    claims = jwt.decode(token);
  } catch {
    return false;
  }
  if (!claims || typeof claims !== 'object') return false;
  const { iss, aud } = claims as { iss?: unknown; aud?: unknown };
  return iss === 'xyne' && (aud === 'xyne-user' || (Array.isArray(aud) && aud.includes('xyne-user')));
}

/** Whether `token` claims to be an app's guest token (its audience), read unverified: resolveGuestToken verifies it. */
export function isGuestToken(token: string): boolean {
  const decoded = jwt.decode(token);
  return !!decoded && typeof decoded === 'object' && decoded.aud === GUEST_TOKEN_AUDIENCE;
}

/** Whether `token`'s header says it is a Claw agent's app token, read unverified: verifyAgentAppToken verifies it. */
export function isAgentAppToken(token: string): boolean {
  try {
    const header = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as { typ?: unknown };
    return header.typ === CLAW_APP_TYP;
  } catch {
    return false;
  }
}
