/**
 * Spaces' tokens naming a user for Claw. Two kinds, each with its own type, so neither can stand
 * in for the other (or for any other Spaces token: they share one signing key, src/claw/jwt.ts).
 *
 *   request  typ `xyne-spaces-delegation+jwt`, aud "xyne-claw-auth": when the backend calls
 *            claw-auth for a user. Bound to that one request: htm (method), htu (path and
 *            query), bh (SHA-256 of the exact body, hex); claw-auth takes it once (jti). It never
 *            leaves the backend's call.
 *   session  typ `xyne-spaces-session+jwt`, aud "xyne-spaces": claw-auth's proof, while the user
 *            is chatting with an agent, that it may act for them as that agent (POST
 *            /claw-agents/delegation-token, with the user's cookie). Handed back to Spaces only
 *            (claw/tokens.ts, issueAgentToken); claw-auth never accepts it as a user.
 *
 * Claims: iss "xyne-spaces", sub <Spaces user id>, ws <workspace id>, iat, exp (iat + 5 min), jti;
 * a request token adds htm, htu, bh (and prp when given); a session token prp
 * "session:<principal id>".
 */

import { createHash, randomUUID } from 'crypto';
import { CLAW_AUTH_AUDIENCE, SPACES_ISSUER, SPACES_SELF_AUDIENCE, signSpacesJwt } from '@/claw/jwt';

export const CLAW_DELEGATION_HEADER = 'x-spaces-delegation';
export const CLAW_DELEGATION_TYP = 'xyne-spaces-delegation+jwt';
export const CLAW_SESSION_TYP = 'xyne-spaces-session+jwt';
const LIFETIME_SECONDS = 300;

/** A token of `typ` for `aud` naming `spacesUserId`, or undefined without a user or signing key. */
function mint(
  typ: string,
  aud: string,
  args: { spacesUserId: string; workspaceId?: string; claims: Record<string, string> }
): string | undefined {
  const sub = args.spacesUserId?.trim();
  if (!sub) return undefined;
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    {
      ...args.claims,
      iss: SPACES_ISSUER,
      aud,
      sub,
      ...(args.workspaceId ? { ws: args.workspaceId } : {}),
      iat: now,
      exp: now + LIFETIME_SECONDS,
      jti: randomUUID(),
    },
    typ
  );
}

/** The request a delegation token is for. */
type ClawRequest = { method: string; url: string; body?: string | Uint8Array | null };

/** `htm`, `htu` and `bh` for one request: claw-auth checks them against what it received. */
function requestBinding(request: ClawRequest): Record<string, string> {
  const u = new URL(request.url);
  return {
    htm: request.method.toUpperCase(),
    htu: `${u.pathname}${u.search}`,
    bh: createHash('sha256').update(request.body ?? '').digest('hex'),
  };
}

/**
 * `{ 'x-spaces-delegation': <token> }` for one request, or `{}` without a user or signing key.
 * The token is bound to `request` and claw-auth takes it once.
 */
export function clawDelegationHeaders(
  spacesUserId: string | undefined,
  request: ClawRequest,
  workspaceId?: string,
  purpose?: string
): Record<string, string> {
  if (!spacesUserId) return {};
  const token = mint(CLAW_DELEGATION_TYP, CLAW_AUTH_AUDIENCE, {
    spacesUserId,
    ...(workspaceId ? { workspaceId } : {}),
    claims: { ...requestBinding(request), ...(purpose ? { prp: purpose } : {}) },
  });
  return token ? { [CLAW_DELEGATION_HEADER]: token } : {};
}

/** A session token: the user is chatting with agent principal `principalId` in `workspaceId`. */
export function mintClawSessionToken(args: {
  spacesUserId: string;
  workspaceId: string;
  principalId: string;
}): string | undefined {
  return mint(CLAW_SESSION_TYP, SPACES_SELF_AUDIENCE, {
    spacesUserId: args.spacesUserId,
    workspaceId: args.workspaceId,
    claims: { prp: `session:${args.principalId}` },
  });
}
