/**
 * The Claw session token: what names a signed-in user to claw-auth. Spaces mints one with every
 * session JWT (auth/core/sessions/accessCookies.ts) and sets it in a cookie sent only to claw-auth's
 * path. claw-auth hands it back with its service assertion on `clawUserBinding` and the spec's
 * clawSessionRoutes; every other route refuses it.
 *
 * ES256, Spaces' key (auth/core/s2s/serviceKeys.ts), typ `xyne-claw-session+jwt`, aud "xyne-claw-auth". Claims:
 * sub, ws, om, sid, wsa, iat, exp (the session JWT's lifetime), jti. The session, user and org
 * member are re-checked on every use (auth/core/logins/session.ts), so a logout ends it at once.
 */

import { randomUUID } from 'crypto';
import { config } from '@/config/env';
import { CLAW_AUTH_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from '@/auth/core/s2s/serviceKeys';

export const CLAW_SESSION_HEADER = 'x-xyne-claw-session';
export const CLAW_SESSION_TYP = 'xyne-claw-session+jwt';

export interface ClawSessionClaims {
  sub: string;
  workspaceId: string;
  memberId: string;
  sid: string;
  wsa: string;
}

/** A token for `claims` that lasts `lifetimeSeconds`, or undefined when Spaces can't sign. */
export function mintClawSessionToken(claims: ClawSessionClaims, lifetimeSeconds: number): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    {
      iss: SPACES_ISSUER,
      aud: CLAW_AUTH_AUDIENCE,
      sub: claims.sub,
      ws: claims.workspaceId,
      om: claims.memberId,
      sid: claims.sid,
      wsa: claims.wsa,
      iat: now,
      exp: now + lifetimeSeconds,
      jti: randomUUID(),
    },
    CLAW_SESSION_TYP
  );
}

/** The claims of a Claw session token Spaces signed, or why it is refused. */
export function clawSessionClaims(token: unknown): ClawSessionClaims | 'expired' | 'invalid' {
  const verified = verifyEs256(token, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: CLAW_AUTH_AUDIENCE,
    typ: CLAW_SESSION_TYP,
    maxLifetimeSeconds: config.jwt.expirationSeconds,
  });
  if (typeof verified === 'string') return verified === 'expired' ? 'expired' : 'invalid';
  const { sub, ws, om, sid, wsa, iat, exp } = verified.payload;
  // As for the session JWT (jwtService.verifyToken): no leeway past exp, and FORCE_LOGOUT_BEFORE applies.
  const { forceLogoutBefore } = config.jwt;
  if (Number(exp) <= Date.now() / 1000 || (forceLogoutBefore && Number(iat) < forceLogoutBefore)) return 'expired';
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  if (!text(sub) || !text(ws) || !text(om) || !text(sid) || !text(wsa)) return 'invalid';
  return { sub, workspaceId: ws, memberId: om, sid, wsa };
}
