/**
 * Where an agent's bot may deliver for a person (a scheduled job's result, a shared run): Spaces
 * decides who is in a channel, claw-auth only asks it. A target that can't be checked is refused.
 *
 *   channel        a person: a Spaces channel both they and the delivering agent's bot are in, as
 *                  Spaces answers it to that bot (GET /api/channels/claw with memberUserId). A run:
 *                  its own run's channel (its row's: a Spaces channel, a WhatsApp chat, a Slack
 *                  channel), where it already is; another channel as for its person, in the
 *                  workspace recorded when it started (none without one, nor for an agent's run).
 *   conversation   a run: its own run's conversation; a person: acl/policies/conversation.ts write
 *   workspace      a person: a Spaces workspace they are in: the one Spaces verified for this
 *                  request, or one they have an active Spaces identity in, in their org. A run:
 *                  only the workspace recorded when it started (its token's), none without one
 */
import type { Request } from "express";
import { listChannels } from "xyne-claw-shared/mcp/spaces-api/channels";
import { prisma } from "../../db.js";
import { requestWorkspaceHint } from "../../lib/spaces-db.js";
import { clawAgentIdForSlug, resolveSpacesAccess } from "../../surfaces/spaces/user-auth.js";
import { errMsg } from "../../lib/errors.js";
import { isAgentRunUser } from "../../lib/agent-owned-run.js";
import { createLogger } from "../../logger.js";
import type { Verdict } from "../guard.js";
import { isPersonInOrg, memoized, type PersonInOrg, type Principal } from "../principal.js";
import { write } from "./conversation.js";
import { jobOf } from "./scheduled-job.js";

const log = createLogger("acl");

/** The run's own AgentRun row, read once per request (a guard may check its channel and conversation). */
function ownRun(p: PersonInOrg & { kind: "run" }) {
  return memoized(`ownRun:${p.sessionId}`, () => prisma.agentRun.findFirst({
    where: { sessionId: p.sessionId, orgId: p.orgId, userId: { in: [...p.ids] } },
    select: { channelId: true, conversationId: true },
  }));
}

/** The person's Spaces id and workspace to ask about a channel: a run's, in its recorded workspace. */
async function spacesMember(p: PersonInOrg, req: Request): Promise<{ spacesUserId: string; workspaceId: string | undefined } | null> {
  if (p.kind === "user") {
    const spacesUserId = req.headers["x-spaces-user-id"];
    return typeof spacesUserId === "string" && spacesUserId ? { spacesUserId, workspaceId: requestWorkspaceHint(req) } : null;
  }
  if (!p.workspaceId || isAgentRunUser(p.userId)) return null;
  const identity = await prisma.userSurfaceIdentity.findFirst({
    where: { surfaceId: "spaces", surfaceWorkspaceId: p.workspaceId, status: "ACTIVE", orgId: p.orgId, userId: { in: [...p.ids] } },
    select: { surfaceUserId: true },
  });
  return identity ? { spacesUserId: identity.surfaceUserId, workspaceId: p.workspaceId } : null;
}

export async function channel(p: Principal, channelId: string, req: Request): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (p.kind === "run" && (await ownRun(p))?.channelId === channelId) return true;
  const member = await spacesMember(p, req);
  if (!member) return false;
  try {
    // /api/channels/claw is an app-login route: asked as the agent's bot, with the person as
    // memberUserId, it answers the channel only when both are in it, which is where the bot posts.
    const clawAgentId = await clawAgentIdForSlug(await deliveringAgent(req), p.orgId);
    if (!clawAgentId) return false;
    const auth = await resolveSpacesAccess(p.userId, member.workspaceId, { clawAgentId }, "scheduled-job");
    if (!auth) return false;
    const { channels } = await listChannels({ ids: [channelId], memberUserId: member.spacesUserId, limit: 1 }, auth);
    return channels.some((c) => c.id === channelId);
  } catch (err) {
    log.warn(`[acl] channel membership check failed channelId=${channelId}: ${errMsg(err)}`);
    return false;
  }
}

/** The agent whose bot would post: an edited job's or a shared run's own; a new job's slug. */
async function deliveringAgent(req: Request): Promise<string | undefined> {
  const { id, sessionId } = req.params as { id?: string; sessionId?: string };
  if (id) return (await jobOf(id))?.agentSlug;
  if (sessionId) return (await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true } }))?.agentSlug;
  const slug = (req.body as { agentSlug?: unknown } | undefined)?.agentSlug;
  return typeof slug === "string" && slug ? slug : undefined;
}

export async function conversation(p: Principal, conversationId: string): Promise<Verdict> {
  if (isPersonInOrg(p) && p.kind === "run" && (await ownRun(p))?.conversationId === conversationId) return true;
  return write(p, conversationId);
}

export async function workspace(p: Principal, workspaceId: string, req: Request): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (p.kind === "run") return p.workspaceId === workspaceId;
  if (requestWorkspaceHint(req) === workspaceId) return true;
  const ids = [...p.ids];
  return !!(await prisma.userSurfaceIdentity.findFirst({
    where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, status: "ACTIVE", orgId: p.orgId, OR: [{ userId: { in: ids } }, { surfaceUserId: { in: ids } }] },
    select: { id: true },
  }));
}
