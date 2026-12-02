import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { errMsg } from "./errors.js";
import { resolveFastMode } from "./fast-mode.js";
import { dispatchSpacesRun } from "../surfaces/spaces/dispatch.js";

const log = createLogger("xyne-ai-continuation");

/** Past this we dispatch anyway and let claw decide. */
const LOCK_WAIT_MAX_MS = 120_000;
const LOCK_POLL_MS = 2_000;

/**
 * Continuation run for a Xyne AI card. No channel for /webhook/result to post
 * into, so this mirrors artifact-app-agents' dispatchRun: pre-create the row,
 * then finalize onto it via agent-chat's internal callback.
 */
export async function dispatchXyneAiContinuationRun(input: {
  agent: { id: string; orgId: string; config?: unknown } | null;
  agentSlug: string;
  conversationId: string;
  userId: string;
  orgId: string;
  prompt: string;
  context?: string | undefined;
  idempotencyKey: string;
  failureMessage: string;
  /** Assistant row the card sits on — this turn's tree parent. */
  chatMessageId: string;
}): Promise<void> {
  try {
    // No user row (the answer or approval is on the card), and the assistant row chains
    // onto the card's turn — off the ROOT the chat reads it as a regenerate
    // fork and pages the question out of view.
    const parentId =
      input.chatMessageId ||
      (await chatMessageRepository
        .latestMessageId(input.conversationId, input.agentSlug)
        .catch(() => null)) ||
      null;

    const assistantMsg = await chatMessageRepository.create({
      conversationId: input.conversationId,
      agentSlug: input.agentSlug,
      userId: input.userId,
      role: "assistant",
      content: "",
      status: "running",
      orgId: input.orgId,
      parentId,
    });

    // The card is clickable before the asking run ends, and that run holds the
    // session lock for tens of seconds — dispatching into it returns
    // `session_locked`, so wait the lock out first.
    const lockKeys = [
      `claw-session-lock:${input.conversationId}_${input.agentSlug}`,
      `claw-session-lock:${input.conversationId}`,
    ];
    const redis = redisService.getConnection();
    const lockWaitDeadline = Date.now() + LOCK_WAIT_MAX_MS;
    let waitedMs = 0;
    while (Date.now() < lockWaitDeadline) {
      const held = await redis.exists(...lockKeys).catch(() => 0);
      if (!held) break;
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
      waitedMs += LOCK_POLL_MS;
    }
    if (waitedMs > 0) {
      log.info(`[continuation] xyne-ai waited ${waitedMs}ms for the conversation lock`);
    }

    const callbackId = randomUUID();
    const base = `${CONFIG.internalUrl}/claw/api/v1/internal/agent-chat/${encodeURIComponent(input.agentSlug)}/chat/${encodeURIComponent(input.conversationId)}`;
    const query = `callbackId=${callbackId}&assistantMessageId=${assistantMsg.id}`;

    const { resolveAgentProviderConfigs } = await import("./agent-provider-config.js");
    const providers = input.agent
      ? await resolveAgentProviderConfigs(
          { id: input.agent.id, config: input.agent.config ?? null },
          { headlessBulk: true },
        ).catch(() => null)
      : null;
    const fastModeEnabled = await resolveFastMode(
      input.conversationId,
      input.agentSlug,
      input.agent?.config ?? null,
    ).catch(() => false);

    const { withAiScreenPresentationTools, withAiScreenPresentationInstructions } = await import(
      "./ai-screen-presentation-tools.js"
    );
    const storedConfig = (input.agent?.config ?? null) as Record<string, unknown> | null;
    const delegationTier = input.agent
      ? (
          await prisma.agent
            .findUnique({ where: { id: input.agent.id }, select: { delegationTier: true } })
            .catch(() => null)
        )?.delegationTier ?? null
      : null;
    const enrichedConfig = storedConfig
      ? withAiScreenPresentationTools(storedConfig, storedConfig["tools"], delegationTier)
      : null;

    // Identity goes as an argument. input.userId is the card's baked target,
    // already gated against the verified clicker by the route; input.orgId stays
    // out of the body (nothing reads it there) but is still used for the chat row
    // above and the run row below.
    const dispatched = await dispatchSpacesRun({
      actor: { kind: "aiCardContinuation", userId: input.userId, agentSlug: input.agentSlug },
      agent: { slug: input.agentSlug, config: input.agent?.config ?? null },
      conversationId: input.conversationId,
      body: {
        task: input.prompt,
        ...(input.context ? { context: input.context } : {}),
        agentSlug: input.agentSlug,
        conversationId: input.conversationId,
        traceId: input.conversationId,
        callbackUrl: `${base}/callback?${query}`,
        progressUrl: `${base}/progress?${query}`,
        idempotencyKey: input.idempotencyKey.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128),
        detached: true,
        __persistedByCaller: true,
        additionalInstructions: withAiScreenPresentationInstructions(undefined),
        ...(enrichedConfig ? { agentConfig: enrichedConfig } : {}),
        ...(providers?.parent ? { provider: providers.parent } : {}),
        ...(providers && Object.keys(providers.providerConfigs).length > 0
          ? { providerConfigs: providers.providerConfigs }
          : {}),
        ...(providers && providers.providerOrder.length > 1
          ? { providerOrder: providers.providerOrder }
          : {}),
        fastMode: fastModeEnabled,
      },
    });

    if (!dispatched.ok) {
      await chatMessageRepository
        .update(assistantMsg.id, { status: "failed", content: input.failureMessage })
        .catch(() => {});
      // Same two-part message: the refusal reason, falling back to the status
      // the way the HTTP path did when the response carried no error text.
      log.error(`[continuation] xyne-ai run failed: ${dispatched.error || `HTTP ${dispatched.status}`}`);
      return;
    }
    const runBody = { sessionId: dispatched.sessionId };

    await agentRunRepository
      .start({
        sessionId: runBody.sessionId,
        userId: input.userId,
        agentSlug: input.agentSlug,
        orgId: input.orgId,
        triggerSource: "chat",
        task: input.prompt,
        conversationId: input.conversationId,
      })
      .catch((err: unknown) => log.warn(`[continuation] xyne-ai run not tracked: ${errMsg(err)}`));

    log.info(`[continuation] xyne-ai → run ${runBody.sessionId} conv=${input.conversationId}`);
  } catch (err) {
    log.error(`[continuation] xyne-ai dispatch error: ${errMsg(err)}`);
  }
}

