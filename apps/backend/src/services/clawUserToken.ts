import jwt from 'jsonwebtoken';
import { config } from '@/config/env';

/**
 * The token a Claw agent run acts as its user with (/internal/claw/user/...): minted when a user
 * runs an agent (the Xyne AI page, the dashboard AI, the daily brief) or mentions one in a channel,
 * and sent back by Claw inside each call's encrypted envelope. Its own secret and audience keep it
 * off every other route; the user is re-checked against the DB on each call.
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

/** The claims of a valid token, else undefined. */
export function verifyClawUserToken(token: string): ClawUserClaims | undefined {
  if (!clawUserTokensEnabled()) return undefined;
  try {
    const claims = jwt.verify(token, config.clawUser.jwtSecret, { algorithms: ['HS256'], audience: AUDIENCE, issuer: ISSUER }) as Partial<ClawUserClaims>;
    if (typeof claims.sub !== 'string' || typeof claims.workspaceId !== 'string' || typeof claims.memberId !== 'string') return undefined;
    return { sub: claims.sub, workspaceId: claims.workspaceId, memberId: claims.memberId, ...(typeof claims.appId === 'string' ? { appId: claims.appId } : {}) };
  } catch {
    return undefined;
  }
}

/** The header that carries a run's token to claw-auth. */
export const CLAW_USER_TOKEN_HEADER = 'x-xyne-claw-user-token';

/** The user a run is for, as the session login sets it. */
type RunUser = { id: string; workspaceId: string; memberId: string };

/** `{ [CLAW_USER_TOKEN_HEADER]: token }` for a run as `user`, or nothing (no user, or Claw user calls off). */
export function clawUserTokenHeader(user: RunUser | undefined, appId?: string): Record<string, string> {
  if (!user?.id || !user.workspaceId || !user.memberId) return {};
  const token = mintClawUserToken({ sub: user.id, workspaceId: user.workspaceId, memberId: user.memberId, ...(appId ? { appId } : {}) });
  return token ? { [CLAW_USER_TOKEN_HEADER]: token } : {};
}
