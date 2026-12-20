/**
 * Who routes/webhook.ts acts as: the person or run behind each Spaces event, automation and run
 * result, and the session context a run's /result may settle.
 */
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import type { SpacesEvent } from "../lib/spaces-delegation.js";
import { ensureUserExists, resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { runPrincipal, userPrincipal } from "../acl/identity.js";
import { getSession, getSessionByConv, setSession, type SessionContext } from "../lib/session-context.js";
import { getRecoveryContextForSession } from "../queue/run-recovery-worker.js";
import type { Request, Response } from "express";
import { currentPrincipal, isSelf, principalOf, type Principal } from "../acl/principal.js";
import { write as conversationWrite } from "../acl/policies/conversation.js";

const log = createLogger("webhook");

/** The person a session context's run acts for (the AgentRun and its ChatMessages are theirs). */
function sessionRunOwner(ctx: SessionContext): string {
  return ctx.targetUserId ?? (ctx.responseMode === "approval" ? ctx.mentionedUserId : ctx.senderId);
}

/**
 * The context a /result settles. The session the run token names first; when that session was
 * never registered (a /goal refire mints a fresh sessionId), the conversation's live context,
 * but only when it is the token run's own: its person, and a conversation that run may write.
 * Otherwise a run token could post its result into someone else's conversation.
 */
export async function resolveResultContext(
  sessionId: string,
  conversationId: string | null | undefined,
  agentSlug: string | null | undefined,
  twinUserScopeId: string | null | undefined,
): Promise<SessionContext | null> {
  const registered = sessionId ? (await getSession(sessionId)) ?? (await getRecoveryContextForSession(sessionId)) : null;
  if (registered || !conversationId || !agentSlug) return registered;
  const byConv = await getSessionByConv(conversationId, agentSlug, twinUserScopeId ?? undefined);
  if (!byConv) return null;
  const p = currentPrincipal();
  if (!p || !isSelf(p, sessionRunOwner(byConv)) || !(await conversationWrite(p, byConv.conversationId))) {
    log.warn(`[webhook/result] refused conversation fallback for session ${sessionId}: not the run's own conversation`);
    return null;
  }
  if (sessionId) await setSession(sessionId, byConv);
  return byConv;
}

/**
 * Who an automation run acts as: the agent itself for its own run (lib/agent-owned-run.ts), else
 * the person Spaces names (Spaces is trusted for who triggered its automation).
 */
export async function automationPrincipal(body: Record<string, unknown>, agentSlug: string, agentOrgId: string | null | undefined): Promise<Principal | null> {
  const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "";
  if (!sessionId) return null;
  if (body["runAs"] === "agent") {
    if (!agentOrgId) return null;
    const agent = await prisma.agent.findUnique({ where: { orgId_slug: { orgId: agentOrgId, slug: agentSlug } }, select: { spacesAppId: true } });
    const now = Math.floor(Date.now() / 1000);
    return runPrincipal({ v: 1, sid: sessionId, uid: AGENT_RUN_USER, aslug: agentSlug, ...(agent?.spacesAppId ? { appid: agent.spacesAppId } : {}), iat: now, exp: now });
  }
  const spacesUserId = typeof body["userId"] === "string" ? body["userId"] : "";
  const workspaceId = typeof body["workspaceId"] === "string" ? body["workspaceId"] : undefined;
  const userId = spacesUserId ? await resolveClawUserIdForSpacesIdentity(spacesUserId, workspaceId).catch(() => undefined) : undefined;
  return userId ? userPrincipal(userId, undefined, [spacesUserId]) : null;
}

/** The event's sender as a principal: their canonical Claw user, mirrored from Spaces on first sight. */
export async function appEventSender(ev: SpacesEvent, agentRow: { id: string; orgId: string }): Promise<Principal | null> {
  const resolve = () => resolveClawUserIdForSpacesIdentity(ev.spacesUserId, ev.workspaceId).catch(() => undefined);
  let userId = await resolve();
  if (!userId) {
    await ensureUserExists(ev.spacesUserId, "webhook", agentRow.orgId, { clawAgentId: agentRow.id, workspaceId: ev.workspaceId }).catch(() => {});
    userId = await resolve();
  }
  return userId ? userPrincipal(userId, undefined, [ev.spacesUserId]) : null;
}

/** The Spaces events that start a run; every other event is acknowledged and dropped. */
export const RUN_EVENT_TYPES: readonly string[] = ["USER_MENTIONED", "APP_MENTIONED", "DIRECT_MESSAGE"];

/**
 * POST /webhook/app/:appId, after the event is verified: its sender writes to the event's
 * conversation like any other writer (conversation.write). A thread Claw hasn't seen yet is
 * claimed for them, so a thread used only through mentions has an owner before anyone names it
 * elsewhere; a sender the policy refuses gets 404 and no run.
 */
export async function senderWritesConversation(req: Request, res: Response, next: (err?: unknown) => void): Promise<void> {
  const { eventType, payload } = (req.body ?? {}) as { eventType?: unknown; payload?: { conversationId?: unknown } };
  const conversationId = payload?.conversationId;
  if (typeof eventType !== "string" || !RUN_EVENT_TYPES.includes(eventType) || typeof conversationId !== "string" || !conversationId) return next();
  const p = principalOf(req);
  let allowed: boolean;
  try {
    allowed = !!p && (await conversationWrite(p, conversationId));
  } catch (err) {
    return next(err);
  }
  if (!allowed) {
    log.info(`[webhook/app] refused: the sender may not write conversation=${conversationId}`);
    res.status(404).json({ success: false, error: "Not found" });
    return;
  }
  next();
}
