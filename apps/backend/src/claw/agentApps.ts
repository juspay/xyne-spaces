/**
 * Claw agents are Spaces apps whose bot user is `userType AGENT` (installApp sets it for an app
 * claw-auth vouches is an agent). Such an app gets stricter rules than a normal app:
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
import { UserStatus, UserType } from '@xyne/shared';
import { installApp } from '@/apps/core/appUtils';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { toScope } from '@/database/repositories/appPermissionRepository';
import { runAsSystem } from '@/database/tenant/context';
import { logger } from '@/utils/logger';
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

/** True when the install's bot user is a Claw agent. */
export async function isAgentBotUser(userId: string): Promise<boolean> {
  const user = await runAsSystem(() => db.user.findUnique({ where: { id: userId }, select: { userType: true } }));
  return user?.userType === UserType.AGENT;
}

/** The agent install of `appId` in `workspaceId`, or null when the app isn't installed there as an agent. */
export async function findAgentInstall(appId: string, workspaceId: string): Promise<AgentInstall | null> {
  const row = await runAsSystem(() =>
    db.installedApps.findFirst({
      where: { appId, user: { workspaceId, userType: UserType.AGENT, status: UserStatus.ACTIVE } },
      select: { id: true, userId: true },
    })
  );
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
  const install = await findAgentInstall(appId, ws);
  return install && install.installedAppId === iid && install.botUserId === userId ? install : null;
}

/** claw-auth's Spaces connectors ask for Claw's data plane's transit lane with this header. */
const CLAW_TRANSIT_LANE_HEADER = 'x-claw-transit-lane';
const TransitLane = z.string().regex(/^\d{1,9}$/).transform(Number);

/**
 * An agent's request may ask for the data plane's lane: the reply is encrypted to the data plane's
 * pinned key (encryption-rust `proxyClient: { role: "claw" }`), and claw-auth, which relays it,
 * can't read it. Only an agent app token can ask.
 */
export function clawTransitLane(req: Request): Request['proxyClient'] {
  const lane = TransitLane.safeParse(req.headers[CLAW_TRANSIT_LANE_HEADER]);
  return lane.success ? { role: 'claw', version: lane.data } : undefined;
}

// ── Installing (claw-auth's "Add to workspace") ─────────────────────────────

export interface AgentInstallView extends AgentInstall {
  name: string;
}

/** Every scope Spaces knows, as "name:type". */
async function knownScopes(): Promise<Set<string>> {
  const rows = await runAsSystem(() => db.availableAppPermission.findMany({ select: { name: true, type: true } }));
  return new Set(rows.map((r) => toScope(r.name, r.type as never)));
}

/** A name for the agent's app, unique in the org (apps are unique by org and name). */
async function freeAppName(name: string, orgId: string): Promise<string> {
  for (const candidate of [name, `${name} (Claw agent)`]) {
    const taken = await runAsSystem(() =>
      db.apps.findFirst({ where: { orgId, name: { equals: candidate, mode: 'insensitive' } }, select: { id: true } })
    );
    if (!taken) return candidate;
  }
  throw new ClawAgentError(`an app named "${name}" already exists in this organization`, 409);
}

/**
 * Add a Claw agent to a workspace as an app with an AGENT bot, approving the scopes Spaces knows
 * (unknown ones are reported as skipped). `appId` is the agent's existing app (claw-auth keeps
 * it), else one is created. Safe to repeat: re-enables a disabled agent and re-syncs its scopes.
 * The caller is a workspace admin AND claw-auth (routes.ts checks both).
 */
export async function installAgentApp(args: {
  appId?: string;
  name: string;
  workspaceId: string;
  adminUserId: string;
  scopes: string[];
}): Promise<AgentInstallView & { granted: string[]; skipped: string[] }> {
  const name = args.name.trim().slice(0, 120);
  if (!name) throw new ClawAgentError('name is required', 400);
  const workspace = await runAsSystem(() => db.workspace.findUnique({ where: { id: args.workspaceId }, select: { orgId: true } }));
  if (!workspace) throw new ClawAgentError('workspace not found', 404);

  let appId = args.appId?.trim();
  if (appId) {
    const app = await repositories.apps.findById(appId);
    if (!app || app.orgId !== workspace.orgId) throw new ClawAgentError('app not found in this organization', 404);
    const other = await runAsSystem(() =>
      db.installedApps.findFirst({ where: { appId, user: { userType: { not: UserType.AGENT } } }, select: { id: true } })
    );
    if (other) throw new ClawAgentError('that app is installed as a normal app; it cannot be a Claw agent', 409);
  } else {
    const app = await repositories.apps.createApp({
      name: await freeAppName(name, workspace.orgId),
      description: 'Claw agent',
      createdBy: args.adminUserId,
      orgId: workspace.orgId,
    });
    appId = app.id;
  }

  const known = await knownScopes();
  const wanted = [...new Set(args.scopes.map((x) => String(x).trim().toLowerCase()))];
  const granted = wanted.filter((x) => known.has(x));
  const skipped = wanted.filter((x) => !known.has(x));
  await repositories.appPermissions.setAppPermissions(appId, granted);
  // A new install copies them APPROVED; an existing one is re-synced to them.
  await installApp(appId, args.workspaceId, { agent: true });

  const row = await runAsSystem(() =>
    db.installedApps.findFirst({
      where: { appId, user: { workspaceId: args.workspaceId, userType: UserType.AGENT } },
      select: { id: true, userId: true },
    })
  );
  if (!row) throw new ClawAgentError('install did not produce an agent bot', 500);
  await runAsSystem(() => db.user.update({ where: { id: row.userId }, data: { status: UserStatus.ACTIVE, name } }));
  logger.info('[ClawAgents] agent app installed', { appId, workspaceId: args.workspaceId, by: args.adminUserId, granted, skipped });
  return { appId, installedAppId: row.id, botUserId: row.userId, workspaceId: args.workspaceId, name, granted, skipped };
}

/** The workspace's Claw agents (active AGENT installs). */
export async function listAgentInstalls(workspaceId: string): Promise<AgentInstallView[]> {
  const rows = await runAsSystem(() =>
    db.installedApps.findMany({
      where: { user: { workspaceId, userType: UserType.AGENT, status: UserStatus.ACTIVE } },
      select: { id: true, appId: true, userId: true, user: { select: { name: true } } },
    })
  );
  return rows.map((r) => ({ appId: r.appId, installedAppId: r.id, botUserId: r.userId, workspaceId, name: r.user.name }));
}

/** The workspaces an agent app is active in (claw-auth, when a caller doesn't know the workspace). */
export async function agentInstallsOfApp(appId: string): Promise<AgentInstall[]> {
  const rows = await runAsSystem(() =>
    db.installedApps.findMany({
      where: { appId, user: { userType: UserType.AGENT, status: UserStatus.ACTIVE } },
      select: { id: true, userId: true, user: { select: { workspaceId: true } } },
    })
  );
  return rows.map((r) => ({ appId, installedAppId: r.id, botUserId: r.userId, workspaceId: r.user.workspaceId }));
}

/** Disable a Claw agent in a workspace: its tokens stop working and it gets no more events. */
export async function disableAgentInstall(appId: string, workspaceId: string, by: string): Promise<void> {
  const install = await findAgentInstall(appId, workspaceId);
  if (!install) throw new ClawAgentError('agent not found in this workspace', 404);
  await runAsSystem(() => db.user.update({ where: { id: install.botUserId }, data: { status: UserStatus.INACTIVE } }));
  logger.info('[ClawAgents] agent app disabled', { appId, workspaceId, by });
}
