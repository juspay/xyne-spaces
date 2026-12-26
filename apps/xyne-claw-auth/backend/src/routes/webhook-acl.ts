/**
 * Who routes/webhook.ts acts as: the person behind each Spaces event, and the session context a
 * run's /result may settle.
 */
import { createLogger } from "../logger.js";
import type { SpacesEvent } from "../lib/spaces-delegation.js";
import { ensureUserExists, resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { agentPrincipal, servicePrincipal, userPrincipal } from "../acl/identity.js";
import { prisma } from "../db.js";
import { getSession, setSession, type SessionContext } from "../lib/session-context.js";
import { getRecoveryContextForSession } from "../queue/run-recovery-worker.js";
import type { Request, Response } from "express";
import { currentPrincipal, principalOf, runAs, type Principal } from "../acl/principal.js";
import { write as conversationWrite } from "../acl/policies/conversation.js";
import { settle } from "../acl/guard.js";

const log = createLogger("webhook");

/**
 * Who an automation run acts as: the agent itself, whose own run it is (lib/agent-owned-run.ts).
 * Null when the payload names no session, or the agent has no org.
 */
export async function automationPrincipal(body: Record<string, unknown>, agentSlug: string, agentOrgId: string | null | undefined): Promise<Principal | null> {
  const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "";
  if (!sessionId || !agentOrgId) return null;
  return agentPrincipal(agentOrgId, agentSlug, sessionId, typeof body["workspaceId"] === "string" ? body["workspaceId"] || undefined : undefined);
}

type OwnRun = { userId: string; orgId: string; agentSlug: string; conversationId: string; channelId: string | null; workspaceId: string | null; task: string; metadata: unknown };

/** The row of the run whose token this request has, when it is `sessionId`'s and has a conversation. */
async function ownRun(sessionId: string): Promise<OwnRun | null> {
  const p = currentPrincipal();
  if (p?.kind !== "run" || p.sessionId !== sessionId || !p.orgId) return null;
  const run = await prisma.agentRun.findUnique({
    where: { sessionId },
    select: { userId: true, orgId: true, agentSlug: true, conversationId: true, channelId: true, workspaceId: true, task: true, metadata: true },
  });
  if (!run?.conversationId || run.orgId !== p.orgId || !p.ids.includes(run.userId)) return null;
  return { ...run, conversationId: run.conversationId };
}

/** A Digital Twin's run whose result may be a draft for its owner, never a reply: any its row doesn't call a conversation's (start-run.ts). */
function mayBeDraft({ agentSlug, metadata }: OwnRun): boolean {
  return agentSlug === "digital-twin" && (metadata as { responseMode?: unknown } | null)?.responseMode !== "conversation";
}

/** For a twin run whose result isn't delivered (resolveResultContext): the queue its owner's next messages wait in. */
export async function undeliveredTwinQueue(sessionId: string): Promise<{ conversationId: string; owner: string } | null> {
  const run = await ownRun(sessionId);
  return run && mayBeDraft(run) ? { conversationId: run.conversationId, owner: run.userId } : null;
}

/**
 * The context a /result settles. The session the run token names first; when that session was
 * never registered (a /goal refire mints a fresh sessionId), one built from that session's own
 * AgentRun row: its person, agent, conversation and channel. No row, no context: a run token
 * settles only its own run, never a conversation the body names.
 */
export async function resolveResultContext(sessionId: string): Promise<SessionContext | null> {
  if (!sessionId) return null;
  const registered = (await getSession(sessionId)) ?? (await getRecoveryContextForSession(sessionId));
  if (registered) return registered;
  const run = await ownRun(sessionId);
  if (!run) {
    log.warn(`[webhook/result] no context for session ${sessionId}: not registered and no run row of the token's run`);
    return null;
  }
  if (mayBeDraft(run)) {
    log.error(`[webhook/result] the context of twin session ${sessionId} is gone; its result is not delivered`);
    return null;
  }
  const agent = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId: run.orgId, slug: run.agentSlug } },
    select: { id: true, spacesAppId: true, spacesAppUserId: true },
  });
  // An API run's caller still gets the result: its callback is kept with the row.
  const { externalResultCallback } = (run.metadata ?? {}) as Pick<SessionContext, "externalResultCallback">;
  const ctx: SessionContext = {
    mentionedUserId: run.userId,
    senderId: run.userId,
    targetUserId: run.userId,
    senderName: "",
    channelId: run.channelId ?? "",
    channelName: "",
    conversationId: run.conversationId,
    task: run.task,
    agentSlug: run.agentSlug,
    agentOrgId: run.orgId,
    ...(agent ? { agentId: agent.id } : {}),
    responseMode: "conversation",
    bot: { clawAgentId: agent?.id ?? "", workspaceId: run.workspaceId },
    spacesAppId: agent?.spacesAppId ?? "",
    spacesAppUserId: agent?.spacesAppUserId ?? "",
    ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
    ...(externalResultCallback ? { externalResultCallback } : {}),
  };
  // Under its session only: it must not stand in for the conversation's live context.
  await setSession(sessionId, ctx, { skipConversationIndex: true });
  return ctx;
}

/**
 * An app event's work while its sender isn't known yet: reads the agent's install, to ask Spaces who
 * they are and to post the setup notice as the agent's bot.
 */
export function beforeSender<T>(fn: () => T): T {
  return runAs(servicePrincipal("run-lookup"), fn);
}

/** The event's sender as a principal: their canonical Claw user, mirrored from Spaces on first sight. */
export async function appEventSender(ev: SpacesEvent, agentRow: { id: string; orgId: string }): Promise<Principal | null> {
  const resolve = () => resolveClawUserIdForSpacesIdentity(ev.spacesUserId, ev.workspaceId).catch(() => undefined);
  let userId = await resolve();
  if (!userId) {
    await beforeSender(() => ensureUserExists(ev.spacesUserId, "webhook", agentRow.orgId, { clawAgentId: agentRow.id, workspaceId: ev.workspaceId }))
      .catch((err: unknown) => log.warn(`[webhook-acl] could not link the sender of an event app=${ev.appId}: ${err instanceof Error ? err.message : err}`));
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
    allowed = !!p && (await settle(await conversationWrite(p, conversationId)));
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
