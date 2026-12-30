import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { errMsg } from "./errors.js";
import { resolveFastMode } from "./fast-mode.js";
import { runFor } from "./run-control.js";
import { bindRun } from "./callback-binding.js";
import { ActAsRefused, asOwnerOnApproval, asPerson } from "./act-as.js";
import { currentPrincipal } from "../acl/principal.js";
import { settle } from "../acl/guard.js";
import * as conversationAcl from "../acl/policies/conversation.js";
import { failChatRun, mintChatSessionId } from "./chat-run-record.js";
import { PLATFORM_TEXT, type BrowserRun } from "./transit.js";

const log = createLogger("xyne-ai-continuation");

/** Past this we dispatch anyway and let claw decide. */
const LOCK_WAIT_MAX_MS = 120_000;
const LOCK_POLL_MS = 2_000;

/**
 * Continuation run for a Xyne AI card. No channel for /webhook/result to post
 * into, so this mirrors artifact-app-agents' dispatchRun: pre-create the rows,
 * then finalize onto it via agent-chat's internal callback.
 *
 * Runs as the card's person, and only into a conversation they may write (acl/policies/conversation.ts).
 * When another person approved the card (`ownerCardApproved`), it is still the card's person's run,
 * on the approver's signed click (lib/act-as.ts asOwnerOnApproval). A refusal is returned, not only
 * logged, so the card can say why nothing continued.
 */
export async function dispatchXyneAiContinuationRun(input: ContinuationInput): Promise<ContinuationResult> {
  const act = <T>(fn: () => Promise<T>) =>
    input.ownerCardApproved ? asOwnerOnApproval(input.userId, input.browser, fn) : asPerson(input.userId, input.orgId, fn);
  try {
    return await act(async () => {
      const p = currentPrincipal();
      if (!p || !(await settle(await conversationAcl.write(p, input.conversationId)))) {
        log.warn(`[xyne-ai-continuation] refused: user=${input.userId} may not write conversation=${input.conversationId}`);
        return { started: false, error: "This conversation can't be continued from here." };
      }
      return (await dispatchAsUser(input)) ? { started: true } : { started: false, error: "The agent could not be started again." };
    });
  } catch (err) {
    if (!(err instanceof ActAsRefused)) throw err;
    log.warn(`[xyne-ai-continuation] refused: ${err.message}`);
    return { started: false, error: "Only the card's owner, or an approval signed on this card, can continue it." };
  }
}

export type ContinuationResult = { started: true } | { started: false; error: string };

interface ContinuationInput {
  agent: { id: string; orgId: string; config?: unknown } | null;
  agentSlug: string;
  conversationId: string;
  userId: string;
  orgId: string;
  /** The run's task; with `browser` (a card click) only claw-auth's label for its records. */
  prompt: string;
  context?: string | undefined;
  /** The click's signature (a card click): the data plane words the run from the click. */
  browser?: BrowserRun | undefined;
  idempotencyKey: string;
  /** Another person approved the card, which was verified as the card person's (lib/run-control.ts RunFor). */
  ownerCardApproved?: boolean | undefined;
  /** Assistant row the card sits on — this turn's tree parent. */
  chatMessageId: string;
}

/** Whether the run was dispatched. */
async function dispatchAsUser(input: ContinuationInput): Promise<boolean> {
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
    const query = `callbackId=${callbackId}`;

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

    // The run's session, chosen here so its stream is bound before it starts (lib/callback-binding.ts).
    const sessionId = mintChatSessionId();
    await bindRun(callbackId, { sid: sessionId, userId: input.userId, orgId: input.orgId, conversationId: input.conversationId, agentSlug: input.agentSlug, assistantMessageId: assistantMsg.id });
    const started = await runFor({
      sessionId,
      userId: input.userId,
      task: input.prompt,
      ...(input.context ? { context: input.context } : {}),
      agentSlug: input.agentSlug,
      orgId: input.orgId,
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
    }, {
      userId: input.userId,
      // Its row, before it is dispatched. No row, no run.
      onTask: async (marker) => {
        await agentRunRepository.start({
          sessionId,
          userId: input.userId,
          agentSlug: input.agentSlug,
          orgId: input.orgId,
          triggerSource: "chat",
          task: marker,
          conversationId: input.conversationId,
        });
      },
      ...(input.browser ? { browser: input.browser } : {}),
      ...(input.ownerCardApproved ? { ownerCardApproved: true } : {}),
    });

    if (!started.ok) {
      await failChatRun(sessionId, started.error);
      await chatMessageRepository
        .update(assistantMsg.id, { status: "failed", content: PLATFORM_TEXT.runFailed })
        .catch(() => {});
      log.error(`[continuation] xyne-ai run failed: ${started.error}`);
      return false;
    }

    log.info(`[continuation] xyne-ai → run ${started.sessionId} conv=${input.conversationId}`);
    return true;
  } catch (err) {
    log.error(`[continuation] xyne-ai dispatch error: ${errMsg(err)}`);
    return false;
  }
}

