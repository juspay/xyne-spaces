import type { Request } from 'express';
import jwt from 'jsonwebtoken';

/**
 * The token of an `Authorization: Bearer <token>` header, if the request has one. The one parser
 * for every login that reads a Bearer (the SDK login, the session login on the SDK API, the
 * framework's user-or-app login), so they always agree on whether there is one.
 */
export function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  return token || undefined;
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
