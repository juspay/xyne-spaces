import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { verifyHs256 } from '@/auth/core/verify';

/**
 * The token the backend gives a Claw agent run for its user: minted (HS256, CLAW_USER_JWT_SECRET)
 * when a user runs an agent (the Xyne AI page, the dashboard AI, the daily brief) or mentions one
 * in a channel. Its own secret and audience keep it off every other route. Claw's own calls as a
 * user (/internal/claw/user/...) carry a token inside the envelope only Claw can encrypt:
 * clawUserTokenClaims verifies it.
 */
const AUDIENCE = 'claw-user';
const ISSUER = 'xyne';

export interface ClawUserClaims {
  /** The user the agent acts as. */
  sub: string;
  workspaceId: string;
  memberId: string;
  /** The agent's app, when the run is for an installed agent (a channel mention). */
  appId?: string;
  /** The auth session the user started the run from: the token ends with it. Absent when nobody was signed in (a scheduled message). */
  sid?: string;
}

/** Whether Claw user calls are set up here (CLAW_USER_JWT_SECRET). */
export function clawUserTokensEnabled(): boolean {
  return !!config.clawUser.jwtSecret;
}

/** A token for `claims`, valid for CLAW_USER_JWT_TTL_SECONDS; undefined when Claw user calls are off. */
export function mintClawUserToken(claims: ClawUserClaims): string | undefined {
  if (!clawUserTokensEnabled()) return undefined;
  return jwt.sign(claims, config.clawUser.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.clawUser.jwtTtlSeconds,
    audience: AUDIENCE,
    issuer: ISSUER,
  });
}

/**
 * The claims of the token in a Claw call as a user, or undefined unless it is one the backend minted
 * (signature, expiry, audience, issuer and algorithm checked) carrying a Claw user token's claims.
 */
export function clawUserTokenClaims(token: string): ClawUserClaims | undefined {
  if (!clawUserTokensEnabled()) return undefined;
  let claims: jwt.JwtPayload | string;
  try {
    claims = verifyHs256(token, config.clawUser.jwtSecret, { audience: AUDIENCE, issuer: ISSUER });
  } catch {
    return undefined;
  }
  if (!claims || typeof claims === 'string') return undefined;
  const { sub, workspaceId, memberId, appId, sid } = claims;
  if (typeof sub !== 'string' || typeof workspaceId !== 'string' || typeof memberId !== 'string') return undefined;
  return {
    sub,
    workspaceId,
    memberId,
    ...(typeof appId === 'string' ? { appId } : {}),
    ...(typeof sid === 'string' ? { sid } : {}),
  };
}

/** The header that carries a run's token to claw-auth. */
export const CLAW_USER_TOKEN_HEADER = 'x-xyne-claw-user-token';

/** The user a run is for, as the session login sets it. */
type RunUser = { id: string; workspaceId: string; memberId: string; sid?: string | undefined };

/** `{ [CLAW_USER_TOKEN_HEADER]: token }` for a run as `user`, or nothing (no user, or Claw user calls off). */
export function clawUserTokenHeader(user: RunUser | undefined, appId?: string): Record<string, string> {
  if (!user?.id || !user.workspaceId || !user.memberId) return {};
  const token = mintClawUserToken({
    sub: user.id,
    workspaceId: user.workspaceId,
    memberId: user.memberId,
    ...(appId ? { appId } : {}),
    ...(user.sid ? { sid: user.sid } : {}),
  });
  return token ? { [CLAW_USER_TOKEN_HEADER]: token } : {};
}
