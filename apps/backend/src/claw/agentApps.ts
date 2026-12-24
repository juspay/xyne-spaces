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
 * - A public-only token (header typ "claw-app-public+jwt", same claims) reads only what is public in
 *   the workspace, on a few routes (claw/publicOnly.ts). Its own typ, so a Spaces version that
 *   doesn't know it refuses it instead of taking it for the agent's full token. `guest` in it is the
 *   guest it reads for, who sees less than the rest of the workspace.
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
import { db } from '@/database/client';
import { findAgentBotInstall } from '@/bypassAcl/workspace/claw';
import { SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';

export const CLAW_APP_TYP = 'claw-app+jwt';
export const CLAW_PUBLIC_APP_TYP = 'claw-app-public+jwt';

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

/** The agent app token type `token`'s header names (not yet verified), or undefined for any other token. */
function agentAppTyp(token: string): string | undefined {
  try {
    const header = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as { typ?: unknown };
    return [CLAW_APP_TYP, CLAW_PUBLIC_APP_TYP].find((typ) => typ === header.typ);
  } catch {
    return undefined;
  }
}

/** True when `token`'s header says it is an agent app token (not yet verified). */
export function isAgentAppToken(token: string): boolean {
  return agentAppTyp(token) !== undefined;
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

/** A 10-minute token for the agent install (`publicOnly`: for public content only, as `guest` when given), or undefined when Spaces has no signing key. */
export function mintAgentAppToken(install: AgentInstall, { publicOnly = false, guest }: { publicOnly?: boolean; guest?: string | undefined } = {}): { token: string; expiresAt: number } | undefined {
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
      ...(guest ? { guest } : {}),
      iat: now,
      exp,
      jti: randomUUID(),
    },
    publicOnly ? CLAW_PUBLIC_APP_TYP : CLAW_APP_TYP
  );
  return token ? { token, expiresAt: exp } : undefined;
}

const AgentClaims = z.object({
  appId: z.string().min(1),
  userId: z.string().min(1),
  iid: z.string().min(1),
  ws: z.string().min(1),
  guest: z.string().min(1).optional(),
});

/**
 * The agent install an agent app token is for: signature, expiry, and that the install still
 * exists with that bot, in that workspace, as an AGENT. Null otherwise.
 */
export async function verifyAgentAppToken(token: string): Promise<(AgentInstall & { publicOnly: boolean; guest?: string }) | null> {
  const typ = agentAppTyp(token);
  if (!typ) return null;
  const result = verifyEs256(token, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ,
    maxLifetimeSeconds: TOKEN_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = AgentClaims.safeParse(result.payload);
  if (!claims.success) return null;
  const { appId, userId, iid, ws, guest } = claims.data;
  const install = await findAgentBotInstall({ appId, botUserId: userId, workspaceId: ws });
  return install && install.installedAppId === iid ? { ...install, publicOnly: typ === CLAW_PUBLIC_APP_TYP, ...(guest ? { guest } : {}) } : null;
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
