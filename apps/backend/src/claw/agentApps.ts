/**
 * Claw agents are Spaces apps whose bot user is `userType AGENT` (installApp sets it when claw-auth
 * says the app is one of its agents). Such an app gets stricter rules than a normal app:
 *
 * - No long-lived token. The app's HS256 JWT (no expiry) is refused for an AGENT install; claw-auth
 *   asks for a 10-minute ES256 token signed by Spaces (POST /api/claw-agents/service/app-token,
 *   claw-auth's service assertion) each time it needs one and stores nothing.
 *   Header typ "claw-app+jwt", claims { iss "xyne-spaces", aud "xyne-spaces-api", appId,
 *   userId (the bot), iid (installed app), ws, iat, exp, jti }. Same appId / userId claims as an
 *   app JWT, so the app middlewares route it the same way.
 * - Events and card clicks reach claw-auth with Spaces-signed event tokens (claw/events.ts), not
 *   an HMAC with the app's signing secret.
 * - The token may ask for Claw's data plane's transit lane (`x-claw-transit-lane`).
 *
 * Normal apps are unchanged.
 */
import { randomUUID } from 'crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { isBrainScope } from '@xyne/brain-core';
import { CollectionRole, UserStatus, UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { CLAW_SHARE_ID } from '@/database/acl/util/collection-access-helper';
import { findAgentBotInstall } from '@/bypassAcl/workspace/claw';
import { SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';

export const CLAW_APP_TYP = 'claw-app+jwt';

export class ClawAgentError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}
const TOKEN_LIFETIME_SECONDS = 600;

export interface AgentInstall {
  appId: string;
  installedAppId: string;
  botUserId: string;
  workspaceId: string;
}

/** True when `token`'s header says it is an agent app token (not yet verified). */
export function isAgentAppToken(token: string): boolean {
  try {
    const header = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as { typ?: unknown };
    return header.typ === CLAW_APP_TYP;
  } catch {
    return false;
  }
}

/**
 * The agent install of `appId` in `workspaceId`, or null when the app isn't installed there as an
 * agent. Runs in the caller's tenant context (the clicking user, or the agent's bot via
 * bypassAcl/workspace/claw.ts).
 */
export async function findAgentInstall(appId: string, workspaceId: string): Promise<AgentInstall | null> {
  const row = await db.installedApps.findFirst({
    where: { appId, user: { workspaceId, userType: UserType.AGENT, status: UserStatus.ACTIVE } },
    select: { id: true, userId: true },
  });
  return row ? { appId, installedAppId: row.id, botUserId: row.userId, workspaceId } : null;
}

/** A 10-minute token for the agent install, or undefined when Spaces has no signing key. */
export function mintAgentAppToken(install: AgentInstall): { token: string; expiresAt: number } | undefined {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + TOKEN_LIFETIME_SECONDS;
  const token = signSpacesJwt(
    {
      iss: SPACES_ISSUER,
      aud: SPACES_API_AUDIENCE,
      appId: install.appId,
      userId: install.botUserId,
      iid: install.installedAppId,
      ws: install.workspaceId,
      iat: now,
      exp,
      jti: randomUUID(),
    },
    CLAW_APP_TYP
  );
  return token ? { token, expiresAt: exp } : undefined;
}

const AgentClaims = z.object({
  appId: z.string().min(1),
  userId: z.string().min(1),
  iid: z.string().min(1),
  ws: z.string().min(1),
});

/**
 * The agent install an agent app token is for: signature, expiry, and that the install still
 * exists with that bot, in that workspace, as an AGENT. Null otherwise.
 */
export async function verifyAgentAppToken(token: string): Promise<AgentInstall | null> {
  const result = verifyEs256(token, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: CLAW_APP_TYP,
    maxLifetimeSeconds: TOKEN_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = AgentClaims.safeParse(result.payload);
  if (!claims.success) return null;
  const { appId, userId, iid, ws } = claims.data;
  const install = await findAgentBotInstall({ appId, botUserId: userId, workspaceId: ws });
  return install && install.installedAppId === iid ? install : null;
}

/** claw-auth's Spaces connectors ask for Claw's data plane's transit lane with this header. */
export const CLAW_TRANSIT_LANE_HEADER = 'x-claw-transit-lane';
const TransitLane = z.string().regex(/^[1-9]\d{0,8}$/).transform(Number);

/**
 * An agent's request may ask for the data plane's lane: the reply is encrypted to the data plane's
 * pinned key (encryption-rust `proxyClient: { role: "claw" }`), and claw-auth, which relays it,
 * can't read it. Only an agent app token can ask.
 */
export function clawTransitLane(req: { headers: Readonly<Request['headers']> }): Request['proxyClient'] {
  const lane = TransitLane.safeParse(req.headers[CLAW_TRANSIT_LANE_HEADER]);
  return lane.success ? { role: 'claw', version: lane.data } : undefined;
}

/**
 * Makes `collectionIds` (all the agent is granted) what its bot can view through Claw, as the request's user: shares
 * the private root collections among them that the user can open (the table ACL; a Brain is never shared), and ends
 * Claw's own shares of the others. Returns the roots changed, or null when the agent is not in the workspace.
 */
export async function shareCollectionsWithAgentBot(
  user: { id: string; workspaceId: string },
  appId: string,
  collectionIds: string[],
): Promise<{ shared: string[]; unshared: string[] } | null> {
  const { workspaceId } = user;
  const install = await findAgentInstall(appId, workspaceId);
  if (!install) return null;
  const { botUserId } = install;

  const granted = await db.collection.findMany({
    where: { id: { in: collectionIds }, deletedAt: null },
    select: { id: true, rootCollectionId: true },
  });
  const rootIds = [...new Set(granted.map((c) => c.rootCollectionId ?? c.id))];

  // A share someone raised to another role since is theirs now.
  const ended = await db.collectionPermission.findMany({
    where: { userId: botUserId, id: { startsWith: CLAW_SHARE_ID }, role: CollectionRole.VIEWER, collectionId: { notIn: rootIds } },
    select: { id: true, collectionId: true },
  });
  await db.collectionPermission.deleteMany({ where: { id: { in: ended.map((p) => p.id) } } });

  const roots = await db.collection.findMany({
    where: { id: { in: rootIds }, isPrivate: true, deletedAt: null, permissions: { none: { userId: botUserId } } },
    select: { id: true, scopeType: true },
  });
  const shared = roots.filter((root) => !isBrainScope(root.scopeType)).map((root) => root.id);
  const now = new Date();
  await db.collectionPermission.createMany({
    data: shared.map((collectionId) => ({
      id: `${CLAW_SHARE_ID}${randomUUID()}`,
      workspaceId,
      collectionId,
      userId: botUserId,
      role: CollectionRole.VIEWER,
      grantedBy: user.id,
      createdAt: now,
      updatedAt: now,
    })),
    skipDuplicates: true,
  });
  return { shared, unshared: ended.map((p) => p.collectionId) };
}
