/**
 * Provider capacity auto-retry.
 *
 * When a run dies because the model provider is over capacity (429 / overloaded
 * / 5xx after fallback), we don't know when it recovers — so instead of making
 * the user come back and re-trigger, we poll: penny-drop the exact model/key
 * (claw's /internal/provider-probe), and the moment it serves again, re-dispatch
 * the original run. Backoff plateaus and gives up after a ~3h cap.
 *
 * Interactive runs get a card ("over capacity, retrying when it's back — or
 * Retry now"); automation runs (no human watching) retry SILENTLY and only
 * surface if they finally give up. The manual buttons live in flow-action.ts
 * (capacity-retry-now / capacity-retry-cancel), which call retryNowByToken /
 * cancelRetryByToken here, for the retried run's own person only.
 */

import { randomUUID } from "node:crypto";
import { Queue, Worker, type Job } from "bullmq";
import { currentPrincipal, runAs, type Principal } from "../acl/principal.js";
import { agentPrincipal, userPrincipal } from "../acl/identity.js";
import { errMsg } from "../lib/errors.js";
import { answersAsBefore, contextFromRow, getSession, keepContext, type SessionContext } from "../lib/session-context.js";
import { redisService } from "../redis.js";
import { CONFIG } from "../config.js";
import { agentRepository, agentRunRepository } from "../repositories/index.js";
import { buildCapacityRetryFlow, RUN_TOOL_LIMIT_KEY } from "xyne-claw-shared";
import type { RunToolLimit } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import type { RecordingRef } from "../surfaces/spaces/recordings.js";
import { getAgentBotAuth } from "../lib/spaces-bot.js";
import { spacesBot } from "../surfaces/spaces/client.js";
import { cancelRun, runFor } from "../lib/run-control.js";
import { cancelRunRecovery } from "./run-recovery-worker.js";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { serviceAuthHeaders } from "../lib/service-assertion.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { sealCard } from "../lib/card-signing.js";
import { spacesResultRoute } from "../lib/spaces-result.js";
import { deliverSpacesResult } from "./spaces-result-queue.js";
import { OWN_RUN_NOTE_REFUSED, RUN_APPROVAL_REQUIRED } from "../lib/approval-retry.js";
import { readNote, signNote } from "../lib/session-note.js";

const log = createLogger("provider-retry");

const QUEUE_NAME = "provider-capacity-retry-sealed";
const CANCEL_PREFIX = "capacity-retry-cancel:";
/** The re-dispatch payload, stored by token so the "Retry now" button (which
 *  only carries the token) can dispatch without the card holding the task. */
const CTX_PREFIX = "sealed:capacity-retry-ctx:";
const CANCEL_TTL_SECONDS = 4 * 60 * 60;
const CTX_TTL_SECONDS = 4 * 60 * 60;

/** Backoff between penny-drops (ms). Plateaus at 15m; index past the end reuses
 *  the last. Short at first (blips clear fast), then patient. */
const BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 900_000];
/** Give up this long after the first failure, then leave the manual button. */
const MAX_WINDOW_MS = Number(process.env["PROVIDER_RETRY_MAX_WINDOW_MS"] ?? 3 * 60 * 60 * 1000);

/** An interactive run restarts only with the user's device signature (RetryRedispatch.runApproval),
 *  good for 5 minutes from when they sent the message: past this, stop polling and leave the card
 *  asking them to mention the agent again. */
const APPROVAL_WINDOW_MS = 4 * 60 * 1000;

function backoffFor(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
}

/** Everything needed to start the original run again. Captured
 *  at failure time from the run's context. */
export interface RetryRedispatch {
  userId: string;
  task: string;
  agentSlug: string;
  orgId: string;
  conversationId: string;
  channelId: string;
  /** MUST be carried for automation/scheduled runs: claw's read-only tool
   *  gating keys on it (isReadOnlyJob), so a retry without it would hand an
   *  automation WRITE tools where the original run was stripped to read-only. */
  eventType?: string;
  provider?: string;
  fastMode?: boolean;
  /** Automation runs forward their result instead of posting a thread reply. */
  resultForwardUrl?: string;
  /** The workspace the original run started in. */
  workspaceId?: string;
  /** Preserve experiment/understanding context across the retry. */
  experiment?: Record<string, unknown>;
  /** The user's device signature for the original run (SessionContext.runApproval). */
  runApproval?: string;
  /** The Spaces message the run answers, which the signature names (a thread or DM run). */
  message?: string;
  /** Spaces' signed word for which agent that message went to, or its note for the agent's own run (SessionContext.spacesAgent). */
  spacesAgent?: string;
  /** The message is `userId`'s own (start-run.ts StartRunInput.startedByPerson); a retry with `fromSessionId` has it in the copied row. */
  startedByPerson?: boolean;
  /** The message is in the conversation already (message-queue.ts QueuedMessage.alreadyPersisted). */
  alreadyPersisted?: boolean;
  /** The message's /record-skill recordings, as references. */
  recordingRefs?: RecordingRef[];
  /** The run's tool limit (xyne-claw-shared run-tool-limit.ts), carried so a run that starts again keeps it. */
  runToolLimit?: RunToolLimit;
  /** How the run answered (SessionContext.responseMode). */
  responseMode?: SessionContext["responseMode"];
  /** How the run works (SessionContext.mode). */
  mode?: SessionContext["mode"];
  /** The run being retried: its row's binding (job, desk canvas, workspace) is copied to the retry's. */
  fromSessionId?: string;
}

export interface ProviderRetryJob {
  retryToken: string;
  attempt: number;
  startedAt: number;
  /** What to penny-drop. */
  provider: string;
  model?: string;
  automation: boolean;
  redispatch: RetryRedispatch;
  /** Interactive only: the card to update in place. */
  card?: { messageId: string; spacesAppId?: string };
}

let queue: Queue<QueuedRetry> | undefined;
let worker: Worker<QueuedRetry> | undefined;

function getQueue(): Queue<QueuedRetry> {
  if (!queue) {
    queue = new Queue<QueuedRetry>(QUEUE_NAME, {
      connection: redisService.getConnection(),
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    });
  }
  return queue;
}

const jobId = (token: string, attempt: number): string => `capacity-retry:${token}:${attempt}`;
const cancelKey = (token: string): string => `${CANCEL_PREFIX}${token}`;
/** What `cancelKey` holds after /stop: a restart already on its way is stopped too. */
const STOPPED = "stopped";
const CANCELLED = "1";
/** The poller goes on, unless /stop came meanwhile. */
const RESUME_LUA = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0`;
/** The tokens of the retries that wait for `agentSlug` in a conversation. */
const waitingKey = (conversationId: string, agentSlug: string): string => `capacity-retry-waiting:${agentSlug}:${conversationId}`;
const ctxKey = (token: string): string => `${CTX_PREFIX}${token}`;

/** The full job minus attempt bookkeeping — enough to dispatch on demand. */
type RetryContext = Pick<ProviderRetryJob, "retryToken" | "provider" | "model" | "automation" | "redispatch" | "card">;

/** The job as BullMQ holds it: sealed under its job id. */
interface QueuedRetry {
  sealed: string;
}

async function addProbe(job: ProviderRetryJob): Promise<void> {
  const id = jobId(job.retryToken, job.attempt);
  await getQueue().add("probe", { sealed: signNote(id, job) }, { delay: backoffFor(job.attempt), jobId: id });
}

/** /stop finds the retry from here on: call it before its card is shown. */
export async function expectProviderRetry(retryToken: string, conversationId: string, agentSlug: string): Promise<void> {
  const waiting = waitingKey(conversationId, agentSlug);
  await redisService.getConnection().sadd(waiting, retryToken);
  await redisService.getConnection().expire(waiting, CTX_TTL_SECONDS);
}

/** Schedule the first penny-drop. Returns the retryToken (also the card id). */
export async function scheduleProviderRetry(params: {
  retryToken: string;
  provider: string;
  model?: string;
  automation: boolean;
  redispatch: RetryRedispatch;
  card?: { messageId: string; spacesAppId?: string };
  /** The conversation where /stop ends it. */
  stoppedIn: string;
}): Promise<void> {
  const job: ProviderRetryJob = {
    retryToken: params.retryToken,
    attempt: 0,
    startedAt: Date.now(),
    provider: params.provider,
    ...(params.model ? { model: params.model } : {}),
    automation: params.automation,
    redispatch: params.redispatch,
    ...(params.card ? { card: params.card } : {}),
  };
  const ctx: RetryContext = {
    retryToken: job.retryToken,
    provider: job.provider,
    ...(job.model ? { model: job.model } : {}),
    automation: job.automation,
    redispatch: job.redispatch,
    ...(job.card ? { card: job.card } : {}),
  };
  const key = ctxKey(params.retryToken);
  await redisService.getConnection().set(key, signNote(key, ctx), "EX", CTX_TTL_SECONDS);
  await expectProviderRetry(params.retryToken, params.stoppedIn, job.redispatch.agentSlug);
  await addProbe(job);
  log.info(`[capacity-retry] scheduled token=${params.retryToken} provider=${params.provider} automation=${params.automation}`);
}

/** The retry kept under `retryToken` when its run is the person's (`ownerIds`: all of their ids). */
async function ownRetry(retryToken: string, ownerIds: readonly string[]): Promise<RetryContext | null> {
  const key = ctxKey(retryToken);
  const ctx = readNote<RetryContext>(key, await redisService.getConnection().get(key));
  return ctx && ownerIds.includes(ctx.redispatch.userId) ? ctx : null;
}

/** How a retry's start went: `ended` can't work again (the user's approval ran out, or the retry is
 *  gone); `failed` may, later. */
export type RetryStart = "started" | "failed" | "ended";

/** "Retry now" button: dispatch immediately and stop the poller; after a failure that may pass, the
 *  poller goes on. `ended` too when the token isn't the person's. */
export async function retryNowByToken(retryToken: string, ownerIds: readonly string[]): Promise<RetryStart> {
  const ctx = await ownRetry(retryToken, ownerIds);
  if (!ctx) return "ended";
  await cancelProviderRetry(retryToken);
  if (await isStopped(retryToken)) return "ended";
  const outcome = await redispatch({ ...ctx, attempt: 0, startedAt: Date.now() });
  if (outcome !== "failed") return outcome;
  const resumed = await redisService.getConnection().eval(RESUME_LUA, 1, cancelKey(retryToken), CANCELLED);
  return resumed === 1 ? "failed" : "ended";
}

/** "Stop retrying" button: stop the poller of the person's own retry. False when it isn't theirs (or expired). */
export async function cancelRetryByToken(retryToken: string, ownerIds: readonly string[]): Promise<boolean> {
  if (!(await ownRetry(retryToken, ownerIds))) return false;
  await cancelProviderRetry(retryToken);
  return true;
}

/** User tapped Stop, or a retry succeeded elsewhere: stop polling. A /stop stays one. */
export async function cancelProviderRetry(retryToken: string): Promise<void> {
  await redisService.getConnection().set(cancelKey(retryToken), CANCELLED, "EX", CANCEL_TTL_SECONDS, "NX");
  log.info(`[capacity-retry] cancelled token=${retryToken}`);
}

/** /stop: the agent's retries that wait in this conversation don't start any more. How many still waited. */
export async function stopProviderRetries(conversationId: string, agentSlug: string): Promise<number> {
  const redis = redisService.getConnection();
  const key = waitingKey(conversationId, agentSlug);
  let waited = 0;
  for (const token of await redis.smembers(key)) {
    if (!(await isCancelled(token))) waited++;
    await redis.set(cancelKey(token), STOPPED, "EX", CANCEL_TTL_SECONDS);
    await redis.srem(key, token);
  }
  return waited;
}

const isStopped = async (retryToken: string): Promise<boolean> => (await redisService.getConnection().get(cancelKey(retryToken))) === STOPPED;

async function isCancelled(retryToken: string): Promise<boolean> {
  return (await redisService.getConnection().get(cancelKey(retryToken))) !== null;
}

/** Penny-drop via claw. Returns the probe state. */
async function probe(job: ProviderRetryJob): Promise<"available" | "capacity" | "permanent"> {
  try {
    const probeUrl = `${CONFIG.xyneClawUrl}/internal/provider-probe`;
    const res = await internalFetch(probeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-claw", "POST", probeUrl),
      },
      body: JSON.stringify({
        provider: job.provider,
        ...(job.model ? { model: job.model } : {}),
        automation: job.automation,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return "capacity";
    const body = (await res.json()) as { data?: { state?: string } };
    const state = body.data?.state;
    return state === "available" || state === "permanent" ? state : "capacity";
  } catch {
    // Probe transport failure — treat as still-down, keep polling.
    return "capacity";
  }
}

/** The retried run's own principal, for the worker (no request): the agent for its own run, else its person, in the run's org. */
async function retryPrincipal(r: RetryRedispatch): Promise<Principal | null> {
  if (!r.userId || !r.orgId) return null;
  return isAgentRunUser(r.userId) ? agentPrincipal(r.orgId, r.agentSlug, `capacity-retry-${randomUUID()}`, r.workspaceId) : userPrincipal(r.userId, r.orgId);
}

/** Start the original run again. Idempotency key = conversation+task so a run that
 *  actually completed elsewhere isn't double-executed. A button click runs as its person
 *  (the run's own, checked by ownRetry); the worker acts as the run's own principal. */
async function redispatch(job: ProviderRetryJob): Promise<RetryStart> {
  try {
    let principal: Principal | null = null;
    if (!currentPrincipal()) {
      principal = await retryPrincipal(job.redispatch);
      if (!principal) {
        log.warn(`[capacity-retry] redispatch refused token=${job.retryToken}: no principal for user=${job.redispatch.userId} agent=${job.redispatch.agentSlug}`);
        return "ended";
      }
    }
    const started = principal ? await runAs(principal, () => rerun(job.redispatch)) : await rerun(job.redispatch);
    if (!started.ok) {
      log.warn(`[capacity-retry] redispatch refused token=${job.retryToken}: ${started.error}`);
      return started.error === RUN_APPROVAL_REQUIRED || started.error === OWN_RUN_NOTE_REFUSED ? "ended" : "failed";
    }
    // /stop came while it started, before its row could be found there.
    if (await isStopped(job.retryToken).catch(() => false)) {
      await cancelRunRecovery(started.sessionId).catch(() => false);
      await cancelRun(started.sessionId, job.redispatch.userId).catch((err: unknown) => log.warn(`[capacity-retry] stopped, but ${started.sessionId} not cancelled: ${errMsg(err)}`));
      return "ended";
    }
    // Started once: a card that couldn't be updated must not start it again.
    await redisService.getConnection().del(ctxKey(job.retryToken)).catch(() => 0);
    return "started";
  } catch (err) {
    log.error(`[capacity-retry] redispatch failed token=${job.retryToken}: ${errMsg(err)}`);
    return "failed";
  }
}

/**
 * Start `r` again, with the user's device signature: `deviceSignature` (made at the approval
 * card), else the original run's (the data plane allows 3 starts per signature in its 5 minutes).
 * It names `r.message` when the run answers a Spaces message.
 */
export async function rerun(r: RetryRedispatch, deviceSignature = r.runApproval): ReturnType<typeof runFor> {
  const retry = { sessionId: randomUUID(), conversationId: r.conversationId };
  // Its row, before it is dispatched: a callback that depends on the binding finds it.
  const row = r.fromSessionId ? await agentRunRepository.startRetry(r.fromSessionId, retry.sessionId, retry.conversationId) : null;
  // A start that is refused leaves no retry row running.
  const failRow = (error: string) => (row ? agentRunRepository.failIfRunning(retry.sessionId, error).catch(() => 0) : 0);
  let started: Awaited<ReturnType<typeof runFor>>;
  try {
    // Kept before the start, as the first run's was: its result is forwarded, not answered in a conversation.
    if (r.resultForwardUrl) {
      const before = (r.fromSessionId ? await getSession(r.fromSessionId) : null) ?? (await contextFromRow(retry.sessionId));
      if (!before) throw new Error("no context for the retry: its result could not be forwarded");
      await keepContext(retry.sessionId, { ...before, resultForwardUrl: r.resultForwardUrl, isAutomation: true });
    }
    started = await runFor(
      {
        sessionId: retry.sessionId,
        userId: r.userId,
        task: r.task,
        agentSlug: r.agentSlug,
        orgId: r.orgId,
        conversationId: retry.conversationId,
        channelId: r.channelId,
        ...(r.workspaceId ? { workspaceId: r.workspaceId } : {}),
        callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
        progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
        ...(r.eventType ? { eventType: r.eventType } : {}),
        ...(r.provider ? { provider: r.provider } : {}),
        ...(typeof r.fastMode === "boolean" ? { fastMode: r.fastMode } : {}),
        ...(r.experiment ? { experiment: r.experiment } : {}),
        ...(r.recordingRefs?.length ? { recordingRefs: r.recordingRefs } : {}),
        // A retry is limited as the run it retries was.
        ...(r.runToolLimit ? { agentConfig: { [RUN_TOOL_LIMIT_KEY]: r.runToolLimit } } : {}),
        ...(r.alreadyPersisted ? { __skipUserMessagePersist: true } : {}),
        ...(r.mode ? { mode: r.mode } : {}),
      },
      {
        userId: r.userId || undefined,
        // The retry's row holds its own run's marker, not the copied one (its conversation may differ).
        ...(row ? { onTask: async (marker: string) => void (await agentRunRepository.setTask(retry.sessionId, marker)) } : {}),
        ...(deviceSignature ? { browser: { deviceSignature, ...(r.message ? { signed: { message: r.message, ...(r.spacesAgent ? { spacesAgent: r.spacesAgent } : {}) } } : {}) } } : {}),
        spacesAgent: r.spacesAgent,
        startedByPerson: r.startedByPerson,
      },
    );
  } catch (err) {
    await failRow(errMsg(err));
    throw err;
  }
  if (!started.ok) await failRow(started.error);
  else if (r.responseMode) {
    await answersAsBefore(started.sessionId, { agentSlug: r.agentSlug, responseMode: r.responseMode, ...(r.mode ? { mode: r.mode } : {}) }).catch((err: unknown) =>
      log.warn(`[provider-retry] how ${started.sessionId} answers wasn't kept: ${errMsg(err)}`),
    );
  }
  return started;
}

/** Update the interactive card in place. No-op for automation / no card. */
async function updateCard(job: ProviderRetryJob, phase: "retrying" | "exhausted" | "cancelled"): Promise<void> {
  // Over: /stop has nothing to end here any more.
  if (phase === "exhausted") await cancelProviderRetry(job.retryToken);
  const card = job.card;
  if (!card?.messageId) return;
  const principal = await retryPrincipal(job.redispatch).catch(() => null);
  if (!principal) return;
  const found = await runAs(principal, async () => {
    const agent = await agentRepository.findBySlug(job.redispatch.agentSlug, job.redispatch.orgId);
    const botAuth = agent ? await getAgentBotAuth(agent.id, job.redispatch.workspaceId) : null;
    return agent && botAuth ? { agentId: agent.id, botAuth } : null;
  }).catch((err: unknown) => {
    log.warn(`[capacity-retry] no bot to update the card token=${job.retryToken}: ${errMsg(err)}`);
    return null;
  });
  if (!found) return;
  const { agentId, botAuth } = found;
  const flow = sealCard(buildCapacityRetryFlow(job.provider, {
    agentSlug: job.redispatch.agentSlug,
    channelId: job.redispatch.channelId,
    conversationId: job.redispatch.conversationId,
    userId: job.redispatch.userId,
    retryToken: job.retryToken,
    phase,
  }));
  try {
    // As the same principal: the bot's token is looked up again through the agent's install.
    await runAs(principal, () => spacesBot("chat/updateMessage", {
      body: {
        messageId: card.messageId,
        flowJSON: flow,
        userId: botAuth.botUserId,
        ...(card.spacesAppId ? { appId: card.spacesAppId } : {}),
        conversationId: job.redispatch.conversationId,
      },
      quick: true,
    }, { clawAgentId: agentId, workspaceId: botAuth.workspaceId }));
  } catch (err) {
    log.warn(`[capacity-retry] card update failed token=${job.retryToken}: ${errMsg(err)}`);
  }
}

/** The retry is over and its run won't start again: the card says so, and a step that waits for the run's result is told. */
async function giveUp(job: ProviderRetryJob, phase: "exhausted" | "cancelled"): Promise<void> {
  const { resultForwardUrl, agentSlug, orgId, fromSessionId } = job.redispatch;
  const target = resultForwardUrl ? spacesResultRoute(resultForwardUrl) : undefined;
  if (target) {
    const error = phase === "cancelled" ? "The run was stopped." : "The model provider is over capacity.";
    await deliverSpacesResult(target, { sessionId: fromSessionId, status: "failed", result: "", error, files: 0 }, { slug: agentSlug, orgId });
  }
  // Last: it ends the retry, and a job picked up again after that does nothing.
  await updateCard(job, phase);
}

async function processRetryJob(bullJob: Job<QueuedRetry>): Promise<void> {
  const job = readNote<ProviderRetryJob>(bullJob.id ?? "", bullJob.data.sealed);
  if (!job) {
    log.error(`[capacity-retry] job ${bullJob.id} dropped: it could not be read`);
    return;
  }
  if (await isCancelled(job.retryToken)) {
    log.info(`[capacity-retry] token=${job.retryToken} cancelled — dropping`);
    if (await isStopped(job.retryToken)) await giveUp(job, "cancelled");
    return;
  }

  const state = await probe(job);
  // Stopped during the probe.
  if (await isStopped(job.retryToken)) return giveUp(job, "cancelled");

  if (state === "available") {
    const outcome = await redispatch(job);
    if (outcome === "started") {
      await cancelProviderRetry(job.retryToken); // stop any sibling attempts
      await updateCard(job, "retrying");
      log.info(`[capacity-retry] token=${job.retryToken} provider back — re-dispatched (attempt ${job.attempt})`);
      return;
    }
    // Its note is refused for good; a person's approval has its own window below.
    if (outcome === "ended" && job.automation) {
      log.warn(`[capacity-retry] token=${job.retryToken} can't be started again — stopping`);
      await giveUp(job, "exhausted");
      return;
    }
    // Dispatch itself failed (not a capacity issue) — fall through to backoff.
  }

  if (!job.automation && Date.now() - job.startedAt >= APPROVAL_WINDOW_MS) {
    await giveUp(job, "exhausted");
    log.info(`[capacity-retry] token=${job.retryToken} the user's approval has expired — stopping`);
    return;
  }

  if (state === "permanent") {
    // A non-self-healing error (bad key, model not allowed). Waiting won't help.
    await giveUp(job, "exhausted");
    log.warn(`[capacity-retry] token=${job.retryToken} permanent probe error — stopping`);
    return;
  }

  // Still down (or redispatch flaked): back off and try again, unless we've hit
  // the give-up window.
  const elapsed = Date.now() - job.startedAt;
  if (elapsed >= MAX_WINDOW_MS) {
    await giveUp(job, "exhausted");
    log.info(`[capacity-retry] token=${job.retryToken} gave up after ${Math.round(elapsed / 60000)}m`);
    return;
  }
  await addProbe({ ...job, attempt: job.attempt + 1 });
}

export function initProviderRetryWorker(): void {
  if (worker) return;
  worker = new Worker<QueuedRetry>(QUEUE_NAME, processRetryJob, {
    connection: redisService.getConnection(),
    concurrency: 4,
  });
  worker.on("failed", (job, err) => {
    log.error(`[capacity-retry] job ${job?.id} failed: ${err.message}`);
  });
  log.info("[capacity-retry] worker started");
}

export async function closeProviderRetryWorker(): Promise<void> {
  await worker?.close();
  worker = undefined;
}
