/**
 * Where an agent's bot may deliver for a person (a scheduled job's result, a shared run): Spaces
 * decides who is in a channel, claw-auth only asks it. A target that can't be checked is refused.
 *
 *   channel        a person: a Spaces channel they are a member of, as Spaces answers it on their
 *                  own Spaces session (GET /api/channels/claw with memberUserId); a request without
 *                  that session can't name a channel. A run: the channel of its own run.
 *   conversation   a run: its own run's conversation; a person: acl/policies/conversation.ts write
 *   workspace      a Spaces workspace the person is in: the one Spaces verified for this request,
 *                  or one they have an active Spaces identity in, in their org
 */
import type { Request } from "express";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { CONFIG } from "../../config.js";
import { prisma } from "../../db.js";
import { requestWorkspaceHint } from "../../lib/spaces-db.js";
import { errMsg } from "../../lib/errors.js";
import { createLogger } from "../../logger.js";
import { isPerson, type PersonPrincipal, type Principal } from "../principal.js";
import { write } from "./conversation.js";

const log = createLogger("acl");

function ownRun(p: PersonPrincipal & { kind: "run" }) {
  return prisma.agentRun.findFirst({
    where: { sessionId: p.sessionId, userId: { in: [...p.ids] } },
    select: { channelId: true, conversationId: true },
  });
}

export async function channel(p: Principal, channelId: string, req: Request): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  if (p.kind === "run") return (await ownRun(p))?.channelId === channelId;
  const cookie = req.headers.cookie;
  const spacesUserId = req.headers["x-spaces-user-id"];
  if (!cookie || typeof spacesUserId !== "string" || !spacesUserId) return false;
  const workspaceId = requestWorkspaceHint(req);
  try {
    const { channels } = await listChannels(
      { ids: [channelId], memberUserId: spacesUserId, limit: 1 },
      { cookie, baseUrl: CONFIG.spacesInternalUrl, ...(workspaceId ? { workspaceId } : {}) },
    );
    return channels.some((c) => c.id === channelId);
  } catch (err) {
    log.warn(`[acl] channel membership check failed channelId=${channelId}: ${errMsg(err)}`);
    return false;
  }
}

export async function conversation(p: Principal, conversationId: string): Promise<boolean> {
  if (p.kind === "run" && (await ownRun(p))?.conversationId === conversationId) return true;
  return write(p, conversationId);
}

export async function workspace(p: Principal, workspaceId: string, req: Request): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  if (p.kind === "user" && requestWorkspaceHint(req) === workspaceId) return true;
  const ids = [...p.ids];
  return !!(await prisma.userSurfaceIdentity.findFirst({
    where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, status: "ACTIVE", orgId: p.orgId, OR: [{ userId: { in: ids } }, { surfaceUserId: { in: ids } }] },
    select: { id: true },
  }));
}
