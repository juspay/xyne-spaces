/**
 * The Claw session token: what names a signed-in user to claw-auth, in place of the Spaces
 * session cookie. claw-auth never needs the cookie, so it cannot act as the user on Spaces' own
 * routes.
 *
 * Spaces mints one with every session JWT (services/accessTokenService.ts) and sets it in a
 * cookie the browser sends only to claw-auth's path; on its own calls to claw-auth for a user it
 * sends one in `x-xyne-claw-session`. claw-auth hands it back to Spaces, with its own service
 * assertion, on the routes Spaces opens to that pair: POST /api/claw-agents/claw-user-binding and
 * the `session` routes in the spec's clawSessionRoutes. Every other Spaces route refuses it: a
 * session route reads only the session cookie.
 *
 * ES256, Spaces' key (claw/jwt.ts), typ `xyne-claw-session+jwt`, aud "xyne-claw-auth".
 * Claims: iss "xyne-spaces", sub <Spaces user id>, ws <workspace id>, om <org member id>,
 * sid <session id>, wsa <the session's login to the workspace>, iat, exp (the session JWT's
 * lifetime), jti. The session, the user and the org member are re-checked on every use
 * (middleware/auth.ts), so a logout ends it at once.
 */

import { randomUUID } from 'crypto';
import { config } from '@/config/env';
import { CLAW_AUTH_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';

export const CLAW_SESSION_HEADER = 'x-xyne-claw-session';
export const CLAW_SESSION_TYP = 'xyne-claw-session+jwt';

export interface ClawSessionClaims {
  /** The Spaces user. */
  sub: string;
  workspaceId: string;
  memberId: string;
  /** The Spaces session the token was minted on. */
  sid: string;
  /** That session's login to the workspace (its transit key is registered under it). */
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
    // It is minted with a session JWT's lifetime, never more.
    maxLifetimeSeconds: config.jwt.expirationSeconds,
  });
  if (typeof verified === 'string') return verified === 'expired' ? 'expired' : 'invalid';
  const { sub, ws, om, sid, wsa } = verified.payload;
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  if (!text(sub) || !text(ws) || !text(om) || !text(sid) || !text(wsa)) return 'invalid';
  return { sub, workspaceId: ws, memberId: om, sid, wsa };
}
