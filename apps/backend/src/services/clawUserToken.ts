import jwt from 'jsonwebtoken';
import { config } from '@/config/env';

/**
 * The token the backend gives a Claw agent run for its user: minted (HS256, CLAW_USER_JWT_SECRET)
 * when a user runs an agent (the Xyne AI page, the dashboard AI, the daily brief) or mentions one
 * in a channel. Its own secret and audience keep it off every other route. Claw's own calls as a
 * user (/internal/claw/user/...) carry a token Claw signs itself (ES256, its signing key), which the
 * encryption service verifies: clawUserTokenClaims reads it.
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

/**
 * The claims of the token in a Claw call as a user, which the encryption service verified as it
 * opened the envelope (ES256 with Claw's signing public key, PROXY_CLAW_SIGNING_KEYS: signature,
 * audience, issuer, expiry), or undefined when they are not the claims a Claw user token carries.
 */
export function clawUserTokenClaims(token: string): ClawUserClaims | undefined {
  const claims = jwt.decode(token, { json: true });
  if (!claims) return undefined;
  const { sub, workspaceId, memberId, appId } = claims;
  if (typeof sub !== 'string' || typeof workspaceId !== 'string' || typeof memberId !== 'string') return undefined;
  return { sub, workspaceId, memberId, ...(typeof appId === 'string' ? { appId } : {}) };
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
