/**
 * Where an agent's bot may deliver for a person (a scheduled job's result, a shared run): Spaces
 * decides who is in a channel, claw-auth only asks it. A target that can't be checked is refused.
 *
 *   channel        a person: a Spaces channel both they and the delivering agent's bot are in, as
 *                  Spaces answers it to that bot (GET /api/channels/claw with memberUserId). A run:
 *                  the channel of its own run.
 *   conversation   a run: its own run's conversation; a person: acl/policies/conversation.ts write
 *   workspace      a Spaces workspace the person is in: the one Spaces verified for this request,
 *                  or one they have an active Spaces identity in, in their org
 */
import type { Request } from "express";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { prisma } from "../../db.js";
import { requestWorkspaceHint } from "../../lib/spaces-db.js";
import { clawAgentIdForSlug, resolveSpacesAccess } from "../../surfaces/spaces/user-auth.js";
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
  const spacesUserId = req.headers["x-spaces-user-id"];
  if (typeof spacesUserId !== "string" || !spacesUserId) return false;
  try {
    // /api/channels/claw is an app-login route: asked as the agent's bot, with the person as
    // memberUserId, it answers the channel only when both are in it, which is where the bot posts.
    const clawAgentId = await clawAgentIdForSlug(await deliveringAgent(req), p.orgId);
    if (!clawAgentId) return false;
    const auth = await resolveSpacesAccess(p.userId, requestWorkspaceHint(req), { clawAgentId }, "scheduled-job");
    if (!auth) return false;
    const { channels } = await listChannels({ ids: [channelId], memberUserId: spacesUserId, limit: 1 }, auth);
    return channels.some((c) => c.id === channelId);
  } catch (err) {
    log.warn(`[acl] channel membership check failed channelId=${channelId}: ${errMsg(err)}`);
    return false;
  }
}

/** The agent whose bot would post: a new job's slug, an edited job's, or a shared run's. */
async function deliveringAgent(req: Request): Promise<string | undefined> {
  const slug = (req.body as { agentSlug?: unknown } | undefined)?.agentSlug;
  if (typeof slug === "string" && slug) return slug;
  const { id, sessionId } = req.params as { id?: string; sessionId?: string };
  if (id) return (await prisma.scheduledJob.findUnique({ where: { id }, select: { agentSlug: true } }))?.agentSlug;
  if (sessionId) return (await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true } }))?.agentSlug;
  return undefined;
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
