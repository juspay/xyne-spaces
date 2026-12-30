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
