import { createHmac, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '@/config/env';

/**
 * `token`'s claims when it is an HS256 JWT signed with `secret`, and of `issuer` / for `audience`
 * when given. Throws what jwt.verify throws (TokenExpiredError, JsonWebTokenError), so each login
 * keeps its own answer to a bad token. Every HS256 token Spaces checks goes through it.
 */
export function verifyHs256(
  token: string,
  secret: jwt.Secret,
  claims: { issuer?: string; audience?: string } = {},
): jwt.JwtPayload | string {
  return jwt.verify(token, secret, { ...claims, algorithms: ['HS256'] });
}

/** Whether a session JWT issued at `iat` predates FORCE_LOGOUT_BEFORE: it is refused then, whatever its `exp`. */
export function issuedBeforeForceLogout(iat: number | undefined): boolean {
  const forceLogoutBefore = config.jwt.forceLogoutBefore;
  return !!(forceLogoutBefore && iat && iat < forceLogoutBefore);
}

/** Whether two byte strings are equal, compared in constant time (false when the lengths differ). */
export function bytesMatch(expected: Buffer, provided: Buffer): boolean {
  // timingSafeEqual throws on unequal lengths, so check length first.
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

/** Whether `provided` equals `expected`, compared in constant time (UTF-8 bytes). Every shared key, secret and signature string is compared through it. */
export function keysMatch(expected: string, provided: string): boolean {
  return bytesMatch(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'));
}

/** HMAC-SHA256 of `data` with `secret`, as `encoding`: what webhook senders sign their requests with. */
export function hmacSha256(secret: string, data: string | Buffer, encoding: 'hex' | 'base64url'): string {
  return createHmac('sha256', secret).update(data).digest(encoding);
}
