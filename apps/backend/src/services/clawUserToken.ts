import { randomUUID } from 'crypto';
import { DATA_PLANE_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesCanSign, spacesPublicKey, verifyEs256 } from '@/claw/jwt';
import { config } from '@/config/env';

/**
 * The token the backend gives a Claw agent run for its user: minted, signed with Spaces' key
 * (claw/jwt.ts), when a user runs an agent (the Xyne AI page, the dashboard AI, the daily brief),
 * mentions one in a channel or clicks its card. Claw's data plane checks it is the run's own user's
 * (`memberId` is the person passkeyVouch.ts vouched for) before it puts the token in the envelope
 * only it can encrypt; Claw's calls as a user (/internal/claw/user/...) carry it there, and
 * clawUserTokenClaims verifies it again. Its type keeps it off every other route.
 */
const CLAW_USER_TYP = 'claw-user+jwt';
/** The 6 hours claw-auth keeps a run's token, and 30 minutes for the run to start. The data plane takes none longer. */
const LIFETIME_SECONDS = 6.5 * 60 * 60;

export interface ClawUserClaims {
  /** The user the agent acts as. */
  sub: string;
  workspaceId: string;
  memberId: string;
  /** The agent's app, when the run is for an installed agent (a channel mention). */
  appId?: string;
}

/** Whether Claw user calls are set up here: Spaces can sign, and DB encryption opens their envelopes. */
export function clawUserTokensEnabled(): boolean {
  return config.enc.enableDbEncryption && spacesCanSign();
}

/** A token for `claims`, valid for a run's life; undefined when Claw user calls are off. */
export function mintClawUserToken(claims: ClawUserClaims): string | undefined {
  if (!clawUserTokensEnabled()) return undefined;
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    { ...claims, iss: SPACES_ISSUER, aud: DATA_PLANE_AUDIENCE, iat: now, exp: now + LIFETIME_SECONDS, jti: randomUUID() },
    CLAW_USER_TYP
  );
}

/**
 * The claims of the token in a Claw call as a user, or undefined unless it is an unexpired one the
 * backend minted (signature, type, audience and issuer checked) carrying a Claw user token's claims.
 */
export function clawUserTokenClaims(token: string): ClawUserClaims | undefined {
  if (!clawUserTokensEnabled()) return undefined;
  const verified = verifyEs256(token, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: DATA_PLANE_AUDIENCE,
    typ: CLAW_USER_TYP,
    maxLifetimeSeconds: LIFETIME_SECONDS,
  });
  if (typeof verified === 'string') return undefined;
  const { sub, workspaceId, memberId, appId } = verified.payload;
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
