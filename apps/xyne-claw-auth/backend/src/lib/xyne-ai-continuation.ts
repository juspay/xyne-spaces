import { randomUUID } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { errMsg } from "./errors.js";
import { resolveFastMode } from "./fast-mode.js";
import { runFor } from "./run-control.js";
import { RUN_APPROVAL_REQUIRED } from "./start-run.js";

const log = createLogger("xyne-ai-continuation");

/** Past this we dispatch anyway and let claw decide. */
const LOCK_WAIT_MAX_MS = 120_000;
const LOCK_POLL_MS = 2_000;

/**
 * A continuation the data plane refused for want of the user's approval, kept so their
 * browser can sign it and resume (routes/approval-retry.ts, resumeXyneAiContinuation).
 *
 * Keyed by the assistant row it failed on, not a fresh token: the client already has that
 * id, so nothing has to be written onto the message for it to find this. The id is not a
 * secret — the session and the owner check below are what authorize the resume.
 *
 * Long enough to answer a card later in the day; the signature itself is made at the click
 * (it lives 120s), never kept here.
 */
const RETRY_PREFIX = "ai-continuation-retry:";
const RETRY_TTL_SECONDS = 24 * 60 * 60;

type ContinuationInput = {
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
};

/**
 * The signature the browser made when it submitted the card, if it could make one. With it the
 * continuation starts on the first attempt; without it the data plane refuses the run and it is
 * parked for the turn's Continue button. NOT part of ContinuationInput: that is what gets parked
 * in Redis, and a signature lives two minutes — storing one would park a dead proof.
 */
type ContinuationApproval = { deviceSignature: string };

async function parkContinuation(assistantMessageId: string, input: ContinuationInput): Promise<void> {
  await redisService
    .getConnection()
    .set(`${RETRY_PREFIX}${assistantMessageId}`, JSON.stringify(input), "EX", RETRY_TTL_SECONDS)
    .catch((err: unknown) => log.warn(`[continuation] not parked for retry: ${errMsg(err)}`));
}

/**
 * Read, owner-check and delete in ONE step. A GET followed by a DEL would let two concurrent
 * resumes both read before either deleted — single use would then rest on DEL's return value
 * alone, which is true but leaves the owner check sitting in the gap between two commands.
 * Redis runs a script atomically, so here the winner is decided inside Redis.
 *
 * Deleting only when the owner matches matters: GETDEL would hand a stranger's click the
 * power to destroy the entry, and the real user would lose their answers.
 */
const TAKE_IF_OWNER = `
local raw = redis.call('GET', KEYS[1])
if not raw then return nil end
local ok, parsed = pcall(cjson.decode, raw)
if not ok or parsed.userId ~= ARGV[1] then return nil end
redis.call('DEL', KEYS[1])
return raw
`;

/** The parked continuation for `assistantMessageId`, once, for its own user only. */
async function takeParkedContinuation(
  assistantMessageId: string,
  userId: string,
): Promise<ContinuationInput | undefined> {
  const raw = (await redisService
    .getConnection()
    .eval(TAKE_IF_OWNER, 1, `${RETRY_PREFIX}${assistantMessageId}`, userId)
    .catch((err: unknown) => {
      log.warn(`[continuation] retry lookup failed: ${errMsg(err)}`);
      return null;
    })) as string | null;
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    return JSON.parse(raw) as ContinuationInput;
  } catch {
    return undefined;
  }
}

/**
 * Continuation run for a Xyne AI card. No channel for /webhook/result to post
 * into, so this mirrors artifact-app-agents' dispatchRun: pre-create the row,
 * then finalize onto it via agent-chat's internal callback.
 */
export async function dispatchXyneAiContinuationRun(
  input: ContinuationInput,
  approval?: ContinuationApproval,
): Promise<void> {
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

    await startContinuation(input, assistantMsg.id, approval);
  } catch (err) {
    log.error(`[continuation] xyne-ai dispatch error: ${errMsg(err)}`);
  }
}

/**
 * Start the run onto `assistantMessageId`. Shared by the first attempt and a retry the
 * user's browser signed, so both carry the same tools, providers and callbacks — the
 * signature is the only difference.
 */
async function startContinuation(
  input: ContinuationInput,
  assistantMessageId: string,
  approval?: ContinuationApproval,
): Promise<void> {
  try {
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
    const query = `callbackId=${callbackId}&assistantMessageId=${assistantMessageId}`;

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

    const started = await runFor({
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
    }, { userId: input.userId, ...(approval ? { browser: approval } : {}) });

    if (!started.ok) {
      // The data plane refuses a run nobody approved, and this one is dispatched from the
      // server, where there is no browser to sign it. Keep it so the user's browser can
      // sign and resume rather than losing the answers they already gave.
      const resumable = started.error === RUN_APPROVAL_REQUIRED;
      if (resumable) await parkContinuation(assistantMessageId, input);
      await chatMessageRepository
        .update(assistantMessageId, {
          status: "failed",
          // The marker is what the chat keys on to offer continuing (askAIErrorMapping →
          // CONTINUATION_RESUMABLE); it renders the card, not this raw line. It must not
          // CONTAIN another mapping's keyword: that matcher takes the first substring hit,
          // so "…approval-required" here would be swallowed by the device-required card.
          content: resumable
            ? `${input.failureMessage} (resume-continuation)`
            : input.failureMessage,
        })
        .catch(() => {});
      log.error(`[continuation] xyne-ai run failed: ${started.error}`);
      return;
    }

    await agentRunRepository
      .start({
        sessionId: started.sessionId,
        userId: input.userId,
        agentSlug: input.agentSlug,
        orgId: input.orgId,
        triggerSource: "chat",
        task: input.prompt,
        conversationId: input.conversationId,
      })
      .catch((err: unknown) => log.warn(`[continuation] xyne-ai run not tracked: ${errMsg(err)}`));

    log.info(`[continuation] xyne-ai → run ${started.sessionId} conv=${input.conversationId}`);
  } catch (err) {
    log.error(`[continuation] xyne-ai dispatch error: ${errMsg(err)}`);
  }
}

/**
 * Resume the continuation that failed on `assistantMessageId`, with a signature the user's
 * browser just made for its conversation. Theirs only, and once.
 *
 * Two guards, because a button can be clicked twice and a conversation can be open in two
 * tabs: the parked entry is taken single-use (takeParkedContinuation), and the row must
 * still be `failed` — a resume that lost the race finds it `running` and stops rather than
 * starting a second run onto the same message.
 */
export async function resumeXyneAiContinuation(args: {
  assistantMessageId: string;
  userId: string;
  deviceSignature: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  // take the parked run — once, and only for the user who owns it. A second click, or
  // anyone else's click, finds nothing here and stops.
  const parked = await takeParkedContinuation(args.assistantMessageId, args.userId);
  if (!parked) return { ok: false, status: 404, error: "not-found" };

  // the row must still be the failed turn we parked against: two tabs can both reach this
  const status = await chatMessageRepository.statusById(args.assistantMessageId).catch(() => null);
  if (!status) return { ok: false, status: 404, error: "not-found" };
  if (status !== "failed") {
    log.info(`[continuation] resume skipped, message already ${status} id=${args.assistantMessageId}`);
    return { ok: false, status: 409, error: "already-running" };
  }

  // Back to running before dispatch: the row is what the user is looking at, and
  // startContinuation marks it failed again (and re-parks it) if this attempt is refused too.
  await chatMessageRepository
    .update(args.assistantMessageId, { status: "running", content: "" })
    .catch(() => {});

  await startContinuation(parked, args.assistantMessageId, { deviceSignature: args.deviceSignature });
  return { ok: true };
}

