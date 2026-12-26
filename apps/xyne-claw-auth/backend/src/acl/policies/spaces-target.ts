/**
 * Where an agent may post for someone: the channel, thread and workspace a job or shared run goes to.
 *
 *   guard({ …, body: { channelId: channel, conversationId: conversation, workspaceId: workspace } })
 *   → channel(p, "channel-1", req)   may the agent post here for this person?
 *
 *   rule           a person passes if                          a run passes if
 *   channel        both they and the agent's bot are in it     it's the run's own (not a chat's), or its person passes
 *   conversation   conversation.write lets them                it's the run's own, or conversation.write
 *   workspace      they are in it                              it's the one it started in
 *
 * Spaces knows who is in a channel, so this asks Spaces. If it can't get an answer, it refuses.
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

/** The calling run's own row, for its channel and conversation. Read once per request. */
function ownRun(p: PersonInOrg & { kind: "run" }) {
  return memoized(`ownRun:${p.sessionId}`, () => prisma.agentRun.findFirst({
    where: { sessionId: p.sessionId, orgId: p.orgId, userId: { in: [...p.ids] } },
    select: { channelId: true, conversationId: true, triggerSource: true },
  }));
}

/**
 * Who to ask Spaces about, and in which workspace. A person: their signed-in Spaces user. A run: its
 * person, in the workspace it started in. Null when a run has no workspace or no person behind it.
 */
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

/** May the agent post in this channel for `p`? */
export async function channel(p: Principal, channelId: string, req: Request): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  // A run may always post where it already is (a Spaces channel, a WhatsApp chat, a Slack channel).
  // A browser chat isn't in its row's channel, it was only opened there: that one is asked about.
  if (p.kind === "run") {
    const own = await ownRun(p);
    if (own?.channelId === channelId && own.triggerSource !== "chat") return true;
  }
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

/**
 * The agent whose bot would post: the one of the job or run in the URL, or else the one named in the
 * body (a new job).
 */
async function deliveringAgent(req: Request): Promise<string | undefined> {
  const { id, sessionId } = req.params as { id?: string; sessionId?: string };
  if (id) return (await jobOf(id))?.agentSlug;
  if (sessionId) return (await prisma.agentRun.findUnique({ where: { sessionId }, select: { agentSlug: true } }))?.agentSlug;
  const slug = (req.body as { agentSlug?: unknown } | undefined)?.agentSlug;
  return typeof slug === "string" && slug ? slug : undefined;
}

/** May the agent post in this conversation for `p`? */
export async function conversation(p: Principal, conversationId: string): Promise<Verdict> {
  if (isPersonInOrg(p) && p.kind === "run" && (await ownRun(p))?.conversationId === conversationId) return true;
  return write(p, conversationId);
}

/** May `p` use this Spaces workspace? */
export async function workspace(p: Principal, workspaceId: string, req: Request): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  if (p.kind === "run") return p.workspaceId === workspaceId;
  // The workspace Spaces verified for this request, or any other they are an active member of.
  if (requestWorkspaceHint(req) === workspaceId) return true;
  const ids = [...p.ids];
  return !!(await prisma.userSurfaceIdentity.findFirst({
    where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, status: "ACTIVE", orgId: p.orgId, OR: [{ userId: { in: ids } }, { surfaceUserId: { in: ids } }] },
    select: { id: true },
  }));
}
