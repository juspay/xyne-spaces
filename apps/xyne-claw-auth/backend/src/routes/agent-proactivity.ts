/**
 * Routes for agent proactivity: a draft for a channel question nobody tagged the agent in.
 *
 * The Spaces backend decides whether and which agent answers; it asks here for a draft.
 * The run is the agent's own (lib/agent-owned-run.ts), so its editors can open it; read-only, kept to the
 * room (agent-proactivity/tool-policy.ts). Its result goes through the standard
 * /webhook/result with a resultForwardUrl, as Spaces auto-draft's does: saved, cited and
 * finalized there, then forwarded to the backend instead of posted, because the backend
 * checks the conversation again before anything posts.
 */

import { randomUUID } from "crypto";
import { Router, type Request, type Response } from "express";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { proactivityConversationId } from "../lib/conversation-kind.js";
import { asyncHandler } from "../lib/http.js";
import { requireSpacesService } from "../lib/service-assertion.js";
import { runFor } from "../lib/run-control.js";
import { failChatRun } from "../lib/chat-run-record.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { setSession } from "../lib/session-context.js";
import { resolveAgentProviderConfigs } from "../lib/agent-provider-config.js";
import { resolveAgentIdentity, AgentIdentityError } from "../agent-proactivity/identity.js";
import { isInternalCallbackOrigin } from "../surfaces/external-api/delivery.js";
import { PROACTIVE_SKILL } from "../agent-proactivity/skill.js";
import { PROACTIVITY_TRIGGER, denySpacesWrites } from "../agent-proactivity/tool-policy.js";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { sliceOutsideMarkers } from "xyne-claw-shared/text-refs";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import { sealHeld } from "../lib/data-plane.js";
import { createLogger } from "../logger.js";
import { runAs } from "../acl/principal.js";
import { agentPrincipal } from "../acl/identity.js";
import { guard } from "../acl/guard.js";

const log = createLogger("agent-proactivity");

export const agentProactivityRouter: Router = Router();

interface DraftBody {
  agentSlug?: string;
  agentUserId?: string;
  workspaceId?: string;
  channelId?: string;
  conversationId?: string;
  episodeId?: string;
  /** The question as the asker wrote it: what a tagged run gets as its task. */
  task?: string;
  senderName?: string;
  channelName?: string;
  /** Already answered in the thread: draft only what that answer leaves out. */
  onlyAdd?: boolean;
  why?: string;
  /** Where the standard result handler forwards the draft: the backend, internal only. */
  callbackUrl?: string;
  /** Spaces' note for the run (lib/agent-owned-run.ts). */
  clawRunAgent?: string;
}

/** Where Spaces takes a draft (apps/backend services/proactivity/dispatch.ts requestDraft). */
const DRAFT_CALLBACK_PATH = "/api/internal/proactivity/draft/";

const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/**
 * POST /proactivity/draft — the Spaces backend asks an agent for a draft.
 */
agentProactivityRouter.post("/proactivity/draft", requireSpacesService, guard({ who: ["service:xyne-spaces"] }), asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as DraftBody;
  const agentSlug = str(body.agentSlug);
  const workspaceId = str(body.workspaceId);
  const channelId = str(body.channelId);
  const conversationId = str(body.conversationId);
  const episodeId = str(body.episodeId);
  const task = str(body.task);
  const callbackUrl = str(body.callbackUrl);
  const spacesAgent = str(body.clawRunAgent) ?? undefined;
  if (!agentSlug || !workspaceId || !channelId || !conversationId || !episodeId || !task || !callbackUrl) {
    res.status(400).json({ success: false, error: "agentSlug, workspaceId, channelId, conversationId, episodeId, task and callbackUrl are required" });
    return;
  }
  // The draft goes back to the Spaces backend's draft route and nowhere else.
  if (!isInternalCallbackOrigin(callbackUrl) || !new URL(callbackUrl).pathname.startsWith(DRAFT_CALLBACK_PATH)) {
    res.status(400).json({ success: false, error: "callbackUrl must be the Spaces draft callback" });
    return;
  }

  const agent = await prisma.agent.findFirst({
    where: { slug: agentSlug, enabled: true, ...(str(body.agentUserId) ? { spacesAppUserId: str(body.agentUserId)! } : {}) },
    select: { id: true, slug: true, name: true, orgId: true, config: true, spacesAppId: true, spacesAppUserId: true },
  });
  if (!agent) {
    res.status(404).json({ success: false, error: "agent not found" });
    return;
  }
  // Everyone in the channel reads the answer: only an agent anyone may call.
  if (!isAgentInvocableBy(agent.config as Record<string, unknown> | null, null)) {
    res.status(403).json({ success: false, error: "only an agent everyone may call answers without a mention" });
    return;
  }

  let identity;
  try {
    // Fail-closed: an unprompted run acts as the agent's own bot or not at all.
    identity = await resolveAgentIdentity(agent, workspaceId);
  } catch (err) {
    res.status(409).json({ success: false, error: err instanceof AgentIdentityError ? err.message : "agent identity unavailable" });
    return;
  }

  // As a tagged run gets it: the message is the task, the thread is the context. Plus
  // where it is, so the agent can search this channel first, and for a question already
  // answered, that it only adds.
  const senderName = str(body.senderName);
  const channelName = str(body.channelName);
  const context = [
    `Channel: #${channelName ?? channelId} (id ${channelId})`,
    body.onlyAdd === true
      ? "## Already answered\nSomeone has already answered this in the thread. Reply only with what that answer leaves out, without repeating any of it. If it leaves nothing out, reply with nothing."
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const key = `${episodeId}:${agent.slug}:${randomUUID()}`;
  // Its own claw conversation, so the agent's session store never mixes with the
  // tagged runs in the same thread; the real thread rides in the SessionContext.
  const runConversationId = proactivityConversationId(episodeId, agent.slug);
  const baseConfig = (agent.config ?? {}) as Record<string, unknown>;
  const existingPermissions = (baseConfig["toolPermissions"] as Record<string, string> | undefined) ?? {};
  const agentConfig: Record<string, unknown> = {
    ...baseConfig,
    // Code is read in the one shared read-only sandbox, never a writable one of its own,
    // whatever the agent allows its automations.
    allowWriteInReadOnlyJob: false,
    // Belt and braces with the call-boundary guard: every Spaces write denied, so claw
    // never even offers the write tools.
    toolPermissions: denySpacesWrites(existingPermissions),
  };
  const principal = agentPrincipal(agent.orgId, agent.slug, undefined, workspaceId);
  // Held text of the run's conversation: the session and a retry carry its markers.
  const sealed = await sealHeld(
    { orgId: agent.orgId, userId: AGENT_RUN_USER, agentId: agent.id, conversationId: runConversationId },
    [task, context],
    "held",
  ).catch((err: unknown) => {
    log.warn(`[proactivity] could not seal the task agent=${agent.slug}: ${err instanceof Error ? err.message : err}`);
    return null;
  });
  if (!sealed) {
    res.status(503).json({ success: false, error: "could not store the run's text" });
    return;
  }
  const [sealedTask, sealedContext] = sealed;
  const { providerConfigs, providerOrder, parent: providerParent } = await runAs(principal, () =>
    resolveAgentProviderConfigs(agent as Parameters<typeof resolveAgentProviderConfigs>[0], { headlessBulk: true }),
  );

  const sessionId = randomUUID();
  const dispatched = await runAs(principal, () => runFor({
    sessionId,
    userId: AGENT_RUN_USER,
    task: sealedTask,
    context: sealedContext,
    spacesHistory: { conversationId, ...(identity.bot.workspaceId ? { workspaceId: identity.bot.workspaceId } : {}) },
    ...(senderName ? { senderName } : {}),
    ...(channelName ? { channelName } : {}),
    agentSlug: agent.slug,
    orgId: agent.orgId,
    channelId,
    workspaceId,
    conversationId: runConversationId,
    traceId: runConversationId,
    // The standard /webhook/result handles it and forwards it. Named here, so start-run.ts keeps
    // the session written below instead of storing its own.
    callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
    // No progressUrl: an unprompted draft shows nothing in the thread until it posts.
    idempotencyKey: key,
    detached: true,
    // xyne-claw strips every write tool for this kind of run.
    eventType: PROACTIVITY_TRIGGER,
    skills: [PROACTIVE_SKILL],
    __persistedByCaller: true,
    agentConfig,
    ...(providerParent ? { provider: providerParent } : {}),
    ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
    ...(providerOrder.length > 1 ? { providerOrder } : {}),
  }, {
    userId: AGENT_RUN_USER,
    spacesAgent,
    // Its row and its session, before it is dispatched: its tool listing and calls read from them
    // what kind of run it is. Without either, no run.
    onTask: async (marker) => {
      await agentRunRepository.start({
        sessionId,
        userId: AGENT_RUN_USER,
        agentSlug: agent.slug,
        orgId: agent.orgId,
        triggerSource: PROACTIVITY_TRIGGER,
        task: marker,
        conversationId: runConversationId,
        channelId,
        workspaceId,
      });
      await setSession(
        sessionId,
        {
          mentionedUserId: identity.spacesAppUserId,
          senderId: AGENT_RUN_USER,
          ...(spacesAgent ? { spacesAgent } : {}),
          senderName: senderName ?? agent.slug,
          // The room: the call-boundary guard keeps Spaces reads to it and public channels.
          channelId,
          channelName: channelName ?? "",
          conversationId,
          task: marker,
          agentId: agent.id,
          agentOrgId: agent.orgId,
          agentSlug: agent.slug,
          agentName: agent.name,
          responseMode: "conversation",
          triggerSource: PROACTIVITY_TRIGGER,
          // A draft, never a thread reply: forwarded to the backend, which posts it, if anything.
          resultForwardUrl: callbackUrl,
          suppressThreadReply: true,
          // App mode: Spaces is served with the bot's token, never a person's.
          isAutomation: true,
          bot: identity.bot,
          spacesAppId: identity.spacesAppId,
          spacesAppUserId: identity.spacesAppUserId,
          workspaceId,
          traceId: runConversationId,
        },
        // The real thread may have tagged runs of this agent; never shadow their index.
        { skipConversationIndex: true },
      );
    },
  })).catch((err: unknown) => {
    log.warn(`[proactivity] dispatch failed agent=${agent.slug}: ${err instanceof Error ? err.message : err}`);
    return null;
  });
  if (!dispatched?.ok) {
    await runAs(principal, () => failChatRun(sessionId, dispatched?.error ?? "dispatch failed"));
    res.status(502).json({ success: false, error: dispatched?.error ?? `dispatch failed (${dispatched?.status ?? "network"})` });
    return;
  }

  res.json({ success: true, sessionId });

  await runAs(principal, async () => {
    await chatMessageRepository
      .create({
        conversationId: runConversationId,
        agentSlug: agent.slug,
        userId: AGENT_RUN_USER,
        role: "user",
        content: dispatched.task,
        status: "completed",
        orgId: agent.orgId,
      })
      .catch((err: unknown) => log.warn(`[proactivity] user ChatMessage failed: ${err instanceof Error ? err.message : err}`));
  });
  log.info(`[proactivity] dispatched agent=${agent.slug} episode=${episodeId} session=${sessionId}`);
}));

/** A stored card's text blocks (its result is the JSON `{ content: [{ text }], details? }`); any other result as it is. */
function resultText(result: unknown): unknown {
  if (typeof result !== "string") return result;
  try {
    const content = (JSON.parse(result) as { content?: unknown } | null)?.content;
    return Array.isArray(content) ? content.map((b: { text?: unknown } | null) => (typeof b?.text === "string" ? b.text : "")).join("\n") : result;
  } catch {
    return result;
  }
}

/** A run's tool calls as the trace shows them: name, arguments, how it went, the result (markers the reader's browser opens). */
function toolCallsOf(invocations: unknown) {
  if (!Array.isArray(invocations)) return [];
  const clip = (value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
    return text.length > 2000 ? `${sliceOutsideMarkers(text, 0, 2000)}…` : text;
  };
  return (invocations as Array<Record<string, unknown>>).map((call) => ({
    toolName: typeof call["toolName"] === "string" ? call["toolName"] : "unknown",
    args: clip(call["args"] ?? call["input"]),
    result: clip(resultText(call["result"])),
    isError: call["isError"] === true,
    durationMs: typeof call["durationMs"] === "number" ? call["durationMs"] : null,
  }));
}

/**
 * GET /proactivity/episodes/:episodeId/drafts?channelId= — each agent's run for one
 * question, from the runs themselves: the prompt it was given (the run's user message),
 * its tool calls, and what it wrote. The only place a draft is kept. The Spaces backend checks that the reader may
 * see the channel before asking.
 */
agentProactivityRouter.get(
  "/proactivity/episodes/:episodeId/drafts",
  requireSpacesService,
  guard({ who: ["service:xyne-spaces"] }),
  asyncHandler(async (req: Request<{ episodeId: string }>, res: Response) => {
    const episodeId = str(req.params.episodeId);
    const channelId = str(req.query["channelId"]);
    if (!episodeId || !channelId) {
      res.status(400).json({ success: false, error: "episodeId and channelId are required" });
      return;
    }
    const runs = await prisma.agentRun.findMany({
      where: {
        triggerSource: PROACTIVITY_TRIGGER,
        channelId,
        conversationId: { startsWith: proactivityConversationId(episodeId, "") },
      },
      orderBy: { startedAt: "asc" },
      select: {
        agentSlug: true,
        orgId: true,
        conversationId: true,
        status: true,
        result: true,
        error: true,
        model: true,
        totalMs: true,
        toolInvocations: true,
        startedAt: true,
        completedAt: true,
      },
    });
    // Each draft's prompt is its agent's own message: read as that agent.
    const prompts: Array<{ conversationId: string; content: string; createdAt: Date }> = [];
    const agents = new Map<string, { agentSlug: string; orgId: string; conversations: string[] }>();
    for (const run of runs) {
      const key = `${run.orgId}:${run.agentSlug}`;
      const agent = agents.get(key) ?? { agentSlug: run.agentSlug, orgId: run.orgId, conversations: [] };
      agent.conversations.push(run.conversationId ?? "");
      agents.set(key, agent);
    }
    for (const agent of agents.values()) {
      prompts.push(...(await runAs(agentPrincipal(agent.orgId, agent.agentSlug), () => prisma.chatMessage.findMany({
        where: { conversationId: { in: agent.conversations }, role: "user" },
        select: { conversationId: true, content: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }))));
    }
    prompts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    // An agent's rewrite runs in the same conversation: its nth run got its nth prompt.
    const seen = new Map<string, number>();
    const promptOf = (conversationId: string | null) => {
      const n = seen.get(conversationId ?? "") ?? 0;
      seen.set(conversationId ?? "", n + 1);
      return prompts.filter((p) => p.conversationId === conversationId)[n]?.content ?? "";
    };
    res.json({
      success: true,
      data: runs.map(({ toolInvocations, orgId: _org, ...run }) => ({
        ...run,
        task: promptOf(run.conversationId),
        toolCalls: toolCallsOf(toolInvocations),
      })),
    });
  }),
);
