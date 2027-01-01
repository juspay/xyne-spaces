/**
 * Spaces' token naming a user for Claw, when the backend calls claw-auth for that user:
 * typ `xyne-spaces-delegation+jwt` (its own type, so it can't stand in for any other Spaces token:
 * they share one signing key, src/auth/core/s2s/es256.ts), aud "xyne-claw-auth". Bound to that one request:
 * htm (method), htu (path and query), bh (SHA-256 of the exact body, hex); claw-auth takes it once
 * (jti). It never leaves the backend's call.
 *
 * Claims: iss "xyne-spaces", sub <Spaces user id>, ws <workspace id>, sorg, wss and sorgn (the
 * workspace's Spaces org id, status and org name, from Spaces' own database: claw-auth registers or
 * confirms the workspace's Claw org from them), iat, exp (iat + 5 min), jti, htm, htu, bh (and prp when given).
 */

import { createHash, randomUUID } from 'crypto';
import { CLAW_AUTH_AUDIENCE, SPACES_ISSUER, signSpacesJwt } from '@/auth/core/s2s/serviceKeys';
import type { WorkspaceFacts } from '@/claw/workspaceFacts';

export const CLAW_DELEGATION_HEADER = 'x-spaces-delegation';
export const CLAW_DELEGATION_TYP = 'xyne-spaces-delegation+jwt';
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
  opts: {
    workspaceId?: string | undefined;
    purpose?: string | undefined;
    /** The workspace's org and status (workspaceFacts), signed in with `ws`. */
    workspace?: WorkspaceFacts | undefined;
  } = {}
): Record<string, string> {
  const { workspaceId, purpose, workspace } = opts;
  if (!spacesUserId) return {};
  const token = mint(CLAW_DELEGATION_TYP, CLAW_AUTH_AUDIENCE, {
    spacesUserId,
    ...(workspaceId ? { workspaceId } : {}),
    claims: {
      ...requestBinding(request),
      ...(purpose ? { prp: purpose } : {}),
      ...(workspaceId && workspace ? { sorg: workspace.spacesOrgId, wss: workspace.status, sorgn: workspace.spacesOrgName } : {}),
    },
  });
  return token ? { [CLAW_DELEGATION_HEADER]: token } : {};
}
