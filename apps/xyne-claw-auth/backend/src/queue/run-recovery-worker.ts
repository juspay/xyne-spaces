import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { DelayedError, Queue, Worker, type Job } from "bullmq";
import { spacesResultRoute } from "../lib/spaces-result.js";
import { deliverSpacesResult } from "./spaces-result-queue.js";
import { errMsg } from "../lib/errors.js";
import { OWN_RUN_NOTE_REFUSED } from "../lib/approval-retry.js";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { postAgentMessage } from "../surfaces/spaces/post-message.js";
import { enqueueMessage, type QueuedMessage } from "../lib/message-queue.js";

import { systemNote } from "../lib/notice-format.js";
import { createLogger } from "../logger.js";
import { isRunWaitingInQueue } from "./run-execution-queue.js";
import type { BotRef } from "../lib/spaces-bot.js";
import type { SpacesHistoryRequest } from "../lib/data-plane.js";
import { withRunMarkers } from "../lib/session-context.js";
import type { CardClick } from "../lib/transit.js";
import { cancelRun, runFor } from "../lib/run-control.js";
import { isOwnUrl, postRunCallback } from "../lib/internal-service-auth.js";
import { brainBuildRunEnded } from "../lib/brain-card.js";
import { BRAIN_BUILDER_AGENT_SLUG } from "xyne-claw-shared/brain-builder";
import { runToolLimitOf, type RunToolLimit } from "xyne-claw-shared";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { runAs, type Principal } from "../acl/principal.js";
import { agentPrincipal, userPrincipal } from "../acl/identity.js";
import { agentRunRepository } from "../repositories/index.js";
import { runErrorClass } from "../lib/run-error-class.js";
import { readNote, signNote } from "../lib/session-note.js";
import { anyRunStopped, runCancelled } from "../lib/brain-run-stops.js";
const log = createLogger("run-recovery-worker");

const RECOVERY_PREFIX = "sealed:run-recovery:";
const SESSION_TO_ROOT_PREFIX = "sealed:run-recovery-session:";
const RECOVERY_TTL_SECONDS = 24 * 60 * 60;
const QUEUE_NAME = "agent-run-recovery-sealed";

interface RecoveryDispatchPayload {
  userId: string;
  task: string;
  // Stable idempotency key (= rootSessionId) sent to xyne-claw so a re-dispatch
  // of an already-completed run is detected via its GCS result marker and NOT
  // re-executed. Injected in registerRunRecovery.
  idempotencyKey?: string;
  conversationId: string;
  agentSlug: string;
  orgId: string;
  eventType: string;
  traceId: string;
  callbackUrl: string;
  progressUrl: string;
  channelId: string;
  context?: string;
  spacesHistory?: SpacesHistoryRequest;
  detached?: boolean;
  /** Experiment context (/experiment). MUST be carried: xyne-claw injects the
   *  experiment-ledger / experiment-review / end-experiment tools ONLY when this
   *  is present on the /run body (routes/run.ts normalizeExperimentContext →
   *  buildExperimentTools). It used to be dropped here — TypeScript silently
   *  strips the excess property when the dispatch payload is stored, so every
   *  recovery re-dispatch (watchdog timeout, drain handoff, lock defer) landed
   *  WITHOUT the tools and the agent could no longer write to its own ledger
   *  ("Tool experiment-review not found"). Long epochs are exactly the runs that
   *  get recovered, so the first restart silently disarmed the experiment. */
  experiment?: {
    id: string;
    epoch: number;
    deadlineAt: string;
    focus?: string;
    mode?: "review";
  };
  /** /record-skill recording refs. Same excess-property-strip hazard as
   *  `experiment` above: the /run handler re-binds these in Redis under the NEW
   *  sessionId on every dispatch, so losing them on a recovery hop leaves
   *  analyze-skill-recording 404ing against the dead session's binding. */
  recordingRefs?: Array<{
    attachmentId: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
  }>;
  agentConfig?: Record<string, unknown>;
  fastMode?: boolean;
  resumedFromHandoff?: boolean;
  __persistedByCaller?: boolean;
  skills?: Array<{ name: string; content: string }>;
  provider?: string;
  providerOrder?: string[];
  subagentProviders?: Record<string, string>;
  providerConfigs?: Record<string, { apiKey: string; model: string; baseUrl?: string; authType?: string }>;
  sessionToken?: string;
  // Two shapes: `data` (base64, inlined) or `gcsRef` (bytes parked in object
  // storage behind XYNE_RUN_ATTACHMENT_REFS). A replayed payload carrying
  // either one still ingests — xyne-claw accepts both unconditionally.
  attachments?: Array<{
    fileName: string;
    mimeType: string;
    data?: string | undefined;
    gcsRef?: string | undefined;
    sizeBytes?: number | undefined;
  }>;
  workspaceId?: string;
  resultForwardUrl?: string;
  resolveMentions?: boolean;
}

export interface RecoverySessionContext {
  mentionedUserId: string;
  senderId: string;
  senderName: string;
  channelId: string;
  channelName: string;
  conversationId: string;
  task: string;
  /** Agent identity. MUST be carried here: xyne-claw can mint its own
   *  sessionId (e.g. when the dispatch id is not a valid internal id), so
   *  callbacks like /webhook/progress resolve ctx from THIS recovery context
   *  rather than the Redis session. Without agentId, per-agent config reads
   *  silently fall back to defaults. */
  agentId?: string;
  agentOrgId?: string | null;
  agentSlug?: string | undefined;
  agentName?: string | undefined;
  responseMode: "conversation" | "approval";
  /** The sender's approval and what it names, for a run put back in the queue (session-context.ts). */
  runApproval?: string;
  runMessage?: string;
  /** The click on `runMessage`'s card that started the run, when one did. */
  runCard?: CardClick;
  spacesAgent?: string;
  senderSpacesUserId?: string;
  /** Posts as the agent's bot (fresh token per call). */
  bot: BotRef;
  spacesAppId: string;
  spacesAppUserId: string;
  traceId?: string;
  provider?: string;
  progressMessageId?: string;
  /** Automation/workflow result-forward target. MUST be carried here (not only
   *  in the Redis session) because xyne-claw calls back with its OWN sessionId,
   *  which misses the Redis session keyed by the dispatch id — so /webhook/result
   *  resolves ctx via THIS recovery context. Without it, the result-forward
   *  branch is skipped and the handler tries to post to an empty Spaces channel
   *  (channelId=""), which Spaces 400s ("Validation error") → the automation
   *  never gets its result and the run is retried pointlessly. */
  resultForwardUrl?: string;
  resolveMentions?: boolean;
  /** SessionContext.mode. */
  mode?: "plan" | "auto";
  /** Mirrors SessionContext.isAutomation — see src/lib/session-context.ts.
   *  Carried through recovery so a replayed automation run still gets the
   *  app-mode Spaces MCP swap even when it has neither externalResultCallback
   *  nor resolveMentions (plain-callback automations set neither). */
  isAutomation?: boolean;
  workspaceId?: string;
  /** Mirrors SessionContext.runToolLimit: a run queued again keeps its tool limit. */
  runToolLimit?: RunToolLimit;
}

interface RunRecoveryState {
  rootSessionId: string;
  activeSessionId: string;
  status: "running" | "completed" | "exhausted";
  /** How often its saved result was offered to its callback (deliverFinished). */
  deliveries?: number;
  retriesUsed: number;
  maxRetries: number;
  timeoutMs: number;
  retryBackoffMs: number;
  lastHeartbeatAt: number;
  retryScheduled: boolean;
  /** The scheduled retry is for a silent run: it is dropped when the run reports again before it starts. */
  retryForSilence?: boolean;
  lastError: string | null;
  /** Count of session_locked deferrals (see deferLockContentionRetry). */
  lockDeferrals?: number;
  /** Count of sandbox_unavailable deferrals (see deferSandboxRetry). */
  sandboxDeferrals?: number;
  dispatchPayload: RecoveryDispatchPayload;
  sessionContext: RecoverySessionContext;
  sessionHistory: string[];
}

type RunRecoveryJobData =
  | { type: "watchdog"; rootSessionId: string; sessionId: string }
  /** `retriesUsed`: the run's count when this retry was scheduled; higher when the job comes, it was handled before. */
  | { type: "dispatch"; rootSessionId: string; reason: string; retriesUsed?: number };

let queue: Queue<RunRecoveryJobData> | undefined;
let worker: Worker<RunRecoveryJobData> | undefined;

/** A finished run's result, as the runtime saved it: its text (stored form) and tools, without cards or files. */
interface FinishedRun {
  sessionId?: string;
  completedAt?: string;
  result?: string;
  toolsUsed?: string[];
}

/**
 * The saved result of this run, when it already finished. xyne-claw writes a result
 * marker to GCS (claw-results/<idempotencyKey>.json) the moment a run finishes,
 * BEFORE the result callback — which a deploy/SIGTERM can drop. The marker is
 * the deploy-survivable source of truth for "this finished". If present, a
 * (re-)dispatch would re-run already-completed, side-effecting work — so
 * deliverFinished gives its result instead (the 2026-06-11 "completed sessions
 * re-ran on restart" incident).
 * Null on missing/unreadable marker (safe → allow the retry).
 */
async function finishedRun(state: RunRecoveryState): Promise<FinishedRun | null> {
  try {
    const { gcsService } = await import("../services/storageService.js");
    const buf = await gcsService.getFileBuffer(`claw-results/${recoveryIdempotencyKey(state)}.json`);
    const marker = JSON.parse(buf.toString("utf8")) as FinishedRun & { status?: string };
    return marker.status === "completed" ? marker : null;
  } catch {
    return null; // 404 / unreadable → treat as not-completed → allow retry
  }
}

function stateKey(rootSessionId: string): string {
  return `${RECOVERY_PREFIX}${rootSessionId}`;
}

function sessionMapKey(sessionId: string): string {
  return `${SESSION_TO_ROOT_PREFIX}${sessionId}`;
}

function watchdogJobId(rootSessionId: string, sessionId: string): string {
  return `recovery-watchdog-${rootSessionId}-${sessionId}`;
}

function dispatchJobId(rootSessionId: string): string {
  return `recovery-dispatch-${rootSessionId}`;
}

function recoveryIdempotencyKey(state: RunRecoveryState): string {
  return state.dispatchPayload.idempotencyKey ?? state.rootSessionId;
}

function isSessionLockedFailure(error?: string | null): boolean {
  return error === "session_locked" || error?.includes("session_locked") === true;
}

/** A writable dev sandbox could not be provisioned: the agent-sandbox operator
 *  had no warm capacity to bind AND the kata node pool was at max nodes. Emitted
 *  by sandbox-repo-setup → run.ts as error:"sandbox_unavailable". Unlike
 *  session_locked (a peer run holds this conversation's lock), capacity here is
 *  owned by the operator + node autoscaler, so we defer and re-dispatch the same
 *  run until a SandboxClaim binds. */
function isSandboxUnavailableFailure(error?: string | null): boolean {
  return error === "sandbox_unavailable" || error?.includes("sandbox_unavailable") === true;
}

/** Failures a retry can never fix.
 *
 *  The GCS archive guard is the motivating case: claw refuses to run when it
 *  finds a NEWER conversation archive than the one it holds, because running
 *  would clobber it. That refusal is a deliberate safety stop, not a transient
 *  fault — re-dispatching just hits the same guard, so it burned all three
 *  attempts and then told the user the request "still failed" (2026-08-18
 *  session 988ef507). Exhaust immediately instead, with the real reason. */
function isNonRetryableFailure(error?: string | null): boolean {
  if (!error) return false;
  return (
    error.includes("Failed to restore newer GCS archive") ||
    error.includes("refusing to run again")
  );
}

/**
 * Did any attempt in this run's history actually DELIVER?
 *
 * Exhaustion is decided from recovery state, which knows nothing about whether
 * a retry produced a result — so a thread could receive two finished designs
 * and still be told the request failed 3/3 times (2026-08-18 /design thread).
 * A completed run carrying a non-empty result is proof the user got an answer;
 * the alarming card is then worse than silence. Best-effort: a query failure
 * must never suppress a legitimate warning, so it returns false.
 */
async function anyAttemptDelivered(state: RunRecoveryState): Promise<boolean> {
  const sessions = [...new Set([state.rootSessionId, ...state.sessionHistory])];
  if (sessions.length === 0) return false;
  try {
    const { prisma } = await import("../db.js");
    const delivered = await prisma.agentRun.count({
      where: { sessionId: { in: sessions }, status: "completed", NOT: { result: null } },
    });
    return delivered > 0;
  } catch (err) {
    log.warn(
      `[run-recovery] delivered-check failed root=${state.rootSessionId}: ${errMsg(err)}`,
    );
    return false;
  }
}

/** Scheduled fires use a one-shot `scheduled_<jobId>_<ts>` conversationId. The
 *  mid-run FIFO for such a key is NEVER drained (no inbound message targets it
 *  and /scheduled-jobs/:id/result has no drain), so lock-contended scheduled
 *  runs must be re-dispatched on a delay instead of queued. */
function isOneShotScheduledConversation(conversationId: string | undefined): boolean {
  return typeof conversationId === "string" && conversationId.startsWith("scheduled_");
}

const LOCK_CONTENTION_RETRY_DELAY_MS = Number(process.env["LOCK_CONTENTION_RETRY_DELAY_MS"] ?? 120_000);
/** Interactive (Digital Twin / approval-mode) contention resolves fast — the
 *  holder is a live mention run finishing in seconds, not a 15-min scheduled
 *  job — so re-dispatch a starved follow-up tag far sooner than the scheduled
 *  default. A mentioned user shouldn't wait ~2 min for their second tag to get
 *  a draft. Kept comfortably above the runtime's own in-claw lock wait
 *  (SESSION_LOCK_WAIT_MS, ~25s) so we don't churn re-dispatches while the holder
 *  is still mid-run. */
const INTERACTIVE_LOCK_RETRY_DELAY_MS = Number(process.env["INTERACTIVE_LOCK_RETRY_DELAY_MS"] ?? 30_000);
/** Hard cap on lock-contention deferrals. The runtime session lock TTL is 15
 *  min, so the holder either finishes or its lock expires well within
 *  10 × 2 min; the cap only guards against a pathological refresh loop. */
const MAX_LOCK_DEFERRALS = 10;

/** Re-schedule a lock-contended run's dispatch after a delay, WITHOUT
 *  consuming a retry attempt. dispatchRetry's finishedRun check exits
 *  the loop as soon as the lock-holding original finishes and writes its
 *  marker. Returns false when the deferral cap is hit (caller exhausts). */
async function deferLockContentionRetry(
  state: RunRecoveryState,
  delayMs: number = LOCK_CONTENTION_RETRY_DELAY_MS,
): Promise<boolean> {
  state.lockDeferrals = (state.lockDeferrals ?? 0) + 1;
  if (state.lockDeferrals > MAX_LOCK_DEFERRALS) return false;
  state.retryScheduled = true;
  // A silent run's own reports decide whether it is retried (dispatchRetry).
  if (!state.retryForSilence) state.lastHeartbeatAt = Date.now();
  await saveState(state);
  await scheduleDispatch(state, "session_locked — waiting for lock holder", delayMs);
  log.info(`[run-recovery] lock contention deferred root=${state.rootSessionId} deferral=${state.lockDeferrals}/${MAX_LOCK_DEFERRALS} retryInMs=${delayMs}`);
  return true;
}

/** Re-schedule a run that could not get a write sandbox, WITHOUT consuming a
 *  retry attempt — same idempotency guarantee as deferLockContentionRetry
 *  (dispatchRetry's finishedRun marker prevents a double run if the
 *  original later completes). Returns false when the deferral cap is hit so the
 *  caller can exhaust with a clear message. */
/** Tell the thread ONCE that the run is parked waiting for sandbox capacity.
 *  A defer can last minutes (maxSandboxDeferrals x sandboxRetryDelayMs) and the
 *  run terminates before the model replies, so without this the user sees a
 *  mention that produced nothing and re-tags — the exact behaviour this whole
 *  feature exists to remove. Posted on the FIRST deferral only (no spam), and
 *  only for conversation-mode runs that have somewhere to post. Best-effort:
 *  a failed notice must never block the deferral itself. */
async function notifySandboxDeferred(state: RunRecoveryState): Promise<void> {
  const ctx = state.sessionContext;
  if (ctx.responseMode !== "conversation" || !ctx.conversationId || !ctx.channelId) return;
  const waitMinutes = Math.round((CONFIG.maxSandboxDeferrals * CONFIG.sandboxRetryDelayMs) / 60_000);
  await postAgentMessage(ctx.bot, {
    channelId: ctx.channelId,
    conversationId: ctx.conversationId,
    markdownText: [
      systemNote("**Waiting for a sandbox**"),
      "",
      systemNote(`Every dev sandbox is busy. This will start automatically as soon as one frees up, for up to ${waitMinutes} minutes — no need to tag me again.`),
    ].join("\n"),
    metadata: { contentFormat: "markdown" },
  });
}

async function deferSandboxRetry(
  state: RunRecoveryState,
  delayMs: number = CONFIG.sandboxRetryDelayMs,
): Promise<boolean> {
  state.sandboxDeferrals = (state.sandboxDeferrals ?? 0) + 1;
  if (state.sandboxDeferrals > CONFIG.maxSandboxDeferrals) return false;
  state.retryScheduled = true;
  state.lastHeartbeatAt = Date.now();
  await saveState(state);
  await scheduleDispatch(state, "sandbox_unavailable — waiting for write capacity", delayMs);
  if (state.sandboxDeferrals === 1) {
    await notifySandboxDeferred(state).catch((err) => {
      log.warn(`[run-recovery] sandbox-deferred notice failed root=${state.rootSessionId}: ${errMsg(err)}`);
    });
  }
  log.info(`[run-recovery] sandbox unavailable deferred root=${state.rootSessionId} deferral=${state.sandboxDeferrals}/${CONFIG.maxSandboxDeferrals} retryInMs=${delayMs}`);
  return true;
}

async function enqueueLockContentionRun(state: RunRecoveryState): Promise<boolean> {
  const { dispatchPayload, sessionContext } = state;
  if (sessionContext.responseMode !== "conversation") return false;
  if (!dispatchPayload.conversationId || !dispatchPayload.agentSlug || !dispatchPayload.task) return false;
  const workspaceId = dispatchPayload.workspaceId ?? sessionContext.workspaceId;
  const runToolLimit = sessionContext.runToolLimit ?? runToolLimitOf(dispatchPayload.agentConfig);
  const queuedMsg: QueuedMessage = {
    eventId: `lock:${state.rootSessionId}`,
    conversationId: dispatchPayload.conversationId,
    channelId: dispatchPayload.channelId || sessionContext.channelId,
    ...(sessionContext.channelName ? { channelName: sessionContext.channelName } : {}),
    userId: dispatchPayload.userId,
    ...(sessionContext.senderName ? { senderName: sessionContext.senderName } : {}),
    agentSlug: dispatchPayload.agentSlug,
    orgId: dispatchPayload.orgId,
    ...(workspaceId ? { workspaceId } : {}),
    task: dispatchPayload.task,
    eventType: dispatchPayload.eventType,
    ...(isAgentRunUser(dispatchPayload.userId) ? { runConversationId: dispatchPayload.conversationId } : {}),
    ...(dispatchPayload.context ? { context: dispatchPayload.context } : {}),
    ...(dispatchPayload.spacesHistory ? { spacesHistory: dispatchPayload.spacesHistory } : {}),
    ...(sessionContext.resultForwardUrl ? { resultForwardUrl: sessionContext.resultForwardUrl } : {}),
    ...(sessionContext.resolveMentions ? { resolveMentions: sessionContext.resolveMentions } : {}),
    ...(sessionContext.mode ? { mode: sessionContext.mode } : {}),
    ...(sessionContext.runApproval ? { runApproval: sessionContext.runApproval } : {}),
    ...(sessionContext.runMessage ? { runMessage: sessionContext.runMessage } : {}),
    ...(sessionContext.runCard ? { runCard: sessionContext.runCard } : {}),
    ...(sessionContext.spacesAgent ? { spacesAgent: sessionContext.spacesAgent } : {}),
    ...(sessionContext.runMessage && sessionContext.senderSpacesUserId ? { spacesUserId: sessionContext.senderSpacesUserId } : {}),
    // Keep the experiment context across the queue hop, or the drained run comes
    // back without its ledger tools (see RecoveryDispatchPayload.experiment).
    ...(dispatchPayload.experiment ? { experiment: dispatchPayload.experiment } : {}),
    // Keep recording refs across the hop, or the drained /record-skill run
    // re-dispatches with no Redis binding and analyze-skill-recording 404s.
    ...(dispatchPayload.recordingRefs?.length ? { recordingRefs: dispatchPayload.recordingRefs } : {}),
    // Keep the tool limit across the hop, or the drained run comes back with all of the agent's tools.
    ...(runToolLimit ? { runToolLimit } : {}),
    // This run already dispatched once (and persisted its user ChatMessage) before
    // hitting session_locked — the drain re-dispatch must NOT re-persist it, or the
    // retried turn shows up as a duplicate root user row (a branch).
    alreadyPersisted: true,
    startedByPerson: await agentRunRepository.startedByPerson(state.rootSessionId, dispatchPayload.userId).catch(() => false),
    ts: Date.now(),
  };
  const enq = await enqueueMessage(queuedMsg);
  log.info(`[run-recovery] lock contention queued root=${state.rootSessionId} conv=${queuedMsg.conversationId} agent=${queuedMsg.agentSlug} enqueued=${enq.enqueued} deduped=${enq.deduped} full=${enq.full} pos=${enq.position}`);
  return enq.enqueued || enq.deduped;
}

function getQueue(): Queue<RunRecoveryJobData> {
  if (!queue) {
    queue = new Queue<RunRecoveryJobData>(QUEUE_NAME, {
      connection: redisService.getConnection(),
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
  }
  return queue;
}

async function loadState(rootSessionId: string): Promise<RunRecoveryState | null> {
  const key = stateKey(rootSessionId);
  return readNote<RunRecoveryState>(key, await redisService.getConnection().get(key));
}

async function saveState(state: RunRecoveryState): Promise<void> {
  // The error is stored as its class; the branches here read the raw text from memory.
  const stored = { ...state, lastError: state.lastError && runErrorClass(state.lastError) };
  const key = stateKey(state.rootSessionId);
  await redisService.getConnection().set(key, signNote(key, stored), "EX", RECOVERY_TTL_SECONDS);
}

async function mapSessionToRoot(sessionId: string, rootSessionId: string): Promise<void> {
  const key = sessionMapKey(sessionId);
  await redisService.getConnection().set(key, signNote(key, rootSessionId), "EX", RECOVERY_TTL_SECONDS);
}

export async function getRecoveryRootSessionId(sessionId: string): Promise<string | null> {
  const key = sessionMapKey(sessionId);
  const mapped = readNote<string>(key, await redisService.getConnection().get(key));
  if (mapped) return mapped;
  const fallback = await loadState(sessionId);
  return fallback ? sessionId : null;
}

export async function getRecoveryContextForSession(sessionId: string): Promise<RecoverySessionContext | null> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return null;
  const state = await loadState(rootSessionId);
  return state?.sessionContext ?? null;
}

/** True while a handoff continuation or its scheduled retry can still produce a result. */
export async function hasActiveRunRecovery(sessionId: string): Promise<boolean> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return false;
  const state = await loadState(rootSessionId);
  return state?.status === "running";
}

/**
 * Cancel recovery for a run the user explicitly stopped (`/stop`).
 *
 * Without this, `/stop` aborts the in-flight run but recovery keeps watching it:
 * the aborted run stops heart-beating, the watchdog fires "no heartbeat before
 * timeout", `finishedRun` finds no "completed" marker (there is none —
 * it was cancelled, not finished), so recovery RETRIES it. The retry re-dispatches
 * minutes later as a fresh session and posts anyway — silently defeating `/stop`.
 *
 * We flip the state terminal FIRST (so any already-queued watchdog/dispatch that
 * fires before we finish short-circuits on the `status !== "running"` guard), then
 * drop the pending watchdog + dispatch jobs. Idempotent; safe to call on a run
 * that has no recovery state (returns false).
 */
export async function cancelRunRecovery(sessionId: string): Promise<boolean> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return false;
  const state = await loadState(rootSessionId);
  if (!state || state.status !== "running") return false;

  state.status = "exhausted";
  state.retryScheduled = false;
  state.lastError = "cancelled by user (/stop)";
  await saveState(state);

  // Remove watchdogs for every session we've watched (active + historical
  // retries) plus the pending dispatch job, so nothing re-fires.
  const sessions = new Set<string>([state.activeSessionId, ...state.sessionHistory]);
  await Promise.all<unknown>([
    ...[...sessions].map((sid) => removeWatchdog(rootSessionId, sid)),
    getQueue()
      .getJob(dispatchJobId(rootSessionId))
      .then((job) => (job ? job.remove() : undefined)),
  ]).catch((err) =>
    log.warn(`[run-recovery] cancel cleanup partial for root=${rootSessionId}: ${errMsg(err)}`),
  );

  await tellWaitingStep(state, "The run was stopped.");
  log.info(`[run-recovery] cancelled recovery root=${rootSessionId} via /stop (dropped watchdog + dispatch)`);
  return true;
}

interface RunningJob {
  /** Unset once the job is done: work it started may go on, and schedules like any other. */
  jobId: string | undefined;
  /** The job scheduled itself: what it runs with next, and when. */
  again?: { data: RunRecoveryJobData; delayMs: number };
}
/** The recovery job this code runs in. */
const runningJob = new AsyncLocalStorage<RunningJob>();

/**
 * Schedule a recovery job. BullMQ ignores an add whose id is taken, and a running job's still is: one
 * that schedules itself is put back to wait once it is done (processRecoveryJob).
 */
async function scheduleJob(jobId: string, data: RunRecoveryJobData, delayMs: number): Promise<void> {
  const running = runningJob.getStore();
  if (running && running.jobId === jobId) {
    running.again = { data, delayMs };
    return;
  }
  await getQueue().add(data.type, data, { delay: delayMs, jobId });
}

async function scheduleWatchdog(rootSessionId: string, sessionId: string, delayMs: number): Promise<void> {
  if (delayMs <= 0) delayMs = 1_000;
  await scheduleJob(watchdogJobId(rootSessionId, sessionId), { type: "watchdog", rootSessionId, sessionId }, delayMs);
}

async function removeWatchdog(rootSessionId: string, sessionId: string): Promise<void> {
  const job = await getQueue().getJob(watchdogJobId(rootSessionId, sessionId));
  if (job) await job.remove();
}

async function scheduleDispatch({ rootSessionId, retriesUsed }: RunRecoveryState, reason: string, delayMs: number): Promise<void> {
  await scheduleJob(dispatchJobId(rootSessionId), { type: "dispatch", rootSessionId, reason: runErrorClass(reason), retriesUsed }, Math.max(0, delayMs));
}

async function notifyExhausted(state: RunRecoveryState): Promise<void> {
  if (state.sessionContext.responseMode !== "conversation") return;
  const tail = runErrorClass(state.lastError ?? "") === "session-lock"
    ? "Another task was already running in this thread, so this request could not start. Please re-send your message after the current task finishes."
    : "Some application issue is happening while running this query. Admins will get back to you.";
  // "I retried **0/2** times … but it still failed" reads absurd and alarms
  // users — at zero retries the run was interrupted and could not even be
  // redispatched (handoff/dispatch failure), which is a different story than
  // burning through real retries.
  const headline =
    state.retriesUsed > 0
      ? `I retried this request **${state.retriesUsed}/${state.maxRetries}** times after interruptions, but it still failed.`
      : "This request was interrupted and could not be resumed automatically.";
  const message = [
    systemNote("**Could not finish this run**"),
    "",
    systemNote(headline),
    "",
    systemNote(tail),
    "",
    // Session ids are support-desk detail, not part of the explanation — kept,
    // but demoted below the human-readable part instead of interrupting it.
    systemNote(`Session \`${state.activeSessionId}\` (root \`${state.rootSessionId}\`)`),
  ].join("\n");

  await postAgentMessage(state.sessionContext.bot, {
    channelId: state.sessionContext.channelId,
    conversationId: state.sessionContext.conversationId,
    markdownText: message,
    metadata: { contentFormat: "markdown" },
  });
}

/** The rows of its attempts that still say running, once no result is awaited (an experiment reads its own to see whether it goes on). */
async function endRows(state: RunRecoveryState, reason: string, except?: string): Promise<void> {
  for (const sessionId of new Set([...state.sessionHistory, state.activeSessionId])) {
    if (sessionId === except) continue;
    await agentRunRepository.failIfRunning(sessionId, reason).catch(() => 0);
  }
}

/** The Spaces step that waits for the run hears that no answer comes; dropped when an answer is on its way or was taken. */
async function tellWaitingStep(state: RunRecoveryState, error: string): Promise<void> {
  const { resultForwardUrl, agentSlug, agentOrgId } = state.sessionContext;
  const target = resultForwardUrl ? spacesResultRoute(resultForwardUrl) : undefined;
  if (!target) return;
  await deliverSpacesResult(target, { sessionId: state.activeSessionId, status: "failed", result: "", error, files: 0 }, agentSlug && agentOrgId ? { slug: agentSlug, orgId: agentOrgId } : undefined)
    .catch((err) => log.error(`[run-recovery] root=${state.rootSessionId} the waiting step wasn't told: ${errMsg(err)}`));
}

/** `reported`: the run's own failure came in, and whoever took it tells the waiting step, unless a capacity retry goes on. */
async function markExhausted(state: RunRecoveryState, reason: string, reported = false): Promise<void> {
  state.status = "exhausted";
  state.lastError = reason;
  state.retryScheduled = false;
  await saveState(state);
  await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
  await endRows(state, reason);
  if (!reported) await tellWaitingStep(state, "The run ended without an answer.");

  // Recovery gave up, so no result will come: a Brain build run ends here (R17), and Spaces stops
  // the batch it left unfinished (brain-card.ts checks it is the conversation's current build run).
  if (state.sessionContext.agentSlug === BRAIN_BUILDER_AGENT_SLUG) {
    await brainBuildRunEnded(state.sessionContext.conversationId, [state.rootSessionId, state.activeSessionId], { completed: false }).catch(() => false);
  }

  // If any attempt actually answered, the user already has what they asked for
  // and a "recovery exhausted" card just tells them the service is broken while
  // its output sits above it. Record it, don't announce it.
  if (await anyAttemptDelivered(state)) {
    log.info(
      `[run-recovery] exhausted but an attempt delivered root=${state.rootSessionId} reason="${runErrorClass(reason)}" — suppressing user-facing notice`,
    );
    return;
  }

  await notifyExhausted(state).catch((err) => {
    log.warn("[run-recovery] Failed to notify exhausted run:", errMsg(err));
  });
}

/** Whether the recovery still runs: a stop or the run's end may have come while this job waited for something. */
async function stillRunning(rootSessionId: string): Promise<boolean> {
  return (await loadState(rootSessionId))?.status === "running";
}

/** Silent when its retry was scheduled, but it has reported since, or waits in the run queue: it is alive, and only watched. */
async function reportsAgain(state: RunRecoveryState): Promise<boolean> {
  if (!state.retryForSilence) return false;
  const age = Date.now() - state.lastHeartbeatAt;
  const waiting = await isRunWaitingInQueue(state.activeSessionId).catch(() => false);
  if (age >= state.timeoutMs && !waiting) return false;
  await saveState({ ...state, retryScheduled: false, retryForSilence: false, lastError: null, ...(waiting ? { lastHeartbeatAt: Date.now() } : {}) });
  await scheduleWatchdog(state.rootSessionId, state.activeSessionId, waiting ? state.timeoutMs : state.timeoutMs - age);
  log.info(`[run-recovery] root=${state.rootSessionId} session=${state.activeSessionId} is alive — not retrying`);
  return true;
}

/** As stillRunning, after a start that failed: `state` also takes over what the run reported meanwhile. */
async function stillToRetry(state: RunRecoveryState): Promise<boolean> {
  const latest = await loadState(state.rootSessionId);
  if (latest?.status !== "running" || (await reportsAgain(latest))) return false;
  state.lastHeartbeatAt = latest.lastHeartbeatAt;
  state.retryForSilence = latest.retryForSilence ?? false;
  return true;
}

/** What has to be written once a retry runs. Tried a few times: failing here must not start another one. */
async function recordStarted(write: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt === 5) {
        log.error(`[run-recovery] a started retry could not be recorded: ${errMsg(err)}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 200));
    }
  }
}

/** The runtime offers a result again for 5 minutes: its own copy comes first, as only that has the cards and files. */
const OWN_DELIVERY_MS = 6 * 60_000;
const MAX_DELIVERIES = 5;
/** Between two offers, times the offers made: a data plane that is down for some minutes is waited out. */
const DELIVERY_BACKOFF_MS = 2 * 60_000;

async function markCompleted(state: RunRecoveryState): Promise<void> {
  state.status = "completed";
  state.retryScheduled = false;
  await saveState(state);
  await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
}

/**
 * A finished run whose result never came: it is delivered from its marker, as the attempt that
 * finished (only that run's text can be opened) and through its own callback, which settles the
 * recovery. Nothing is run again.
 */
async function deliverFinished(state: RunRecoveryState, finished: FinishedRun, reason: string): Promise<void> {
  const { rootSessionId } = state;
  const sessionId = finished.sessionId ?? "";
  // By its map entry, not the history: a pod can end between a retry's start and its record there.
  const ours = !!sessionId && (await getRecoveryRootSessionId(sessionId)) === rootSessionId;
  const row = ours ? await agentRunRepository.findBySessionId(sessionId) : null;
  if (!(await stillRunning(rootSessionId))) return;
  if (!row || (row.status !== "running" && row.status !== "failed")) {
    await markCompleted(state);
    log.info(`[run-recovery] root=${rootSessionId} already completed (result marker present) — skipping retry`);
    return;
  }

  // What only the run's own callback had: a Digital Twin's draft, and the files or cards a run answers
  // with instead of text. A retried run without text is no result to its callback (webhook.ts empty_result).
  const twin = state.sessionContext.responseMode === "approval";
  const { callbackUrl } = state.dispatchPayload;
  const url = callbackUrl && isOwnUrl(callbackUrl) ? callbackUrl : `${CONFIG.internalUrl}/claw/api/v1/webhook/result`;
  const retried = state.retriesUsed > 0 || state.sessionHistory.length > 1;
  const noText = !finished.result?.trim() && retried && url.endsWith("/webhook/result");
  const age = Date.now() - Date.parse(finished.completedAt ?? "");
  if (age < OWN_DELIVERY_MS) {
    state.retryScheduled = true;
    await saveState(state);
    await scheduleDispatch(state, reason, OWN_DELIVERY_MS - age);
    return;
  }

  state.deliveries = (state.deliveries ?? 0) + 1;
  if (twin || noText || state.deliveries > MAX_DELIVERIES) {
    await markExhausted(state, "result could not be delivered");
    return;
  }
  const replaced = state.activeSessionId;
  state.activeSessionId = sessionId;
  state.retryScheduled = false;
  state.lastHeartbeatAt = Date.now();
  await saveState(state);
  if (replaced !== sessionId) {
    await cancelRun(replaced, state.dispatchPayload.userId).catch(() => undefined);
    await agentRunRepository.failIfRunning(replaced, reason).catch(() => 0);
  }

  const answer = await postRunCallback(
    { sessionId, userId: row.userId, agentSlug: row.agentSlug },
    url,
    {
      sessionId,
      userId: row.userId,
      conversationId: row.conversationId,
      agentSlug: row.agentSlug,
      status: "completed",
      result: finished.result ?? "",
      toolsUsed: finished.toolsUsed ?? [],
    },
    { timeoutMs: 60_000 },
  ).catch((err: unknown) => ({ ok: false, status: errMsg(err) }));
  if (answer.ok) {
    // The callback settles the recovery once it is done; the watchdog comes back when it did not.
    await scheduleWatchdog(rootSessionId, sessionId, state.timeoutMs);
    log.info(`[run-recovery] root=${rootSessionId} finished, its result was delivered from the marker session=${sessionId}`);
    return;
  }
  log.warn(`[run-recovery] root=${rootSessionId} saved result not delivered: ${answer.status}`);
  // Stopped meanwhile: it stays stopped.
  if (!(await stillRunning(rootSessionId))) return;
  // Nobody takes it any more (its scheduled job was deleted).
  if (answer.status === 403 || answer.status === 404) {
    await markCompleted(state);
    await endRows(state, reason);
    return;
  }
  state.retryScheduled = true;
  await saveState(state);
  await scheduleDispatch(state, reason, DELIVERY_BACKOFF_MS * state.deliveries);
}

async function dispatchRetry(rootSessionId: string, reason: string, scheduledAt?: number): Promise<void> {
  const state = await loadState(rootSessionId);
  if (!state || state.status !== "running") return;

  // Idempotency: the run may have actually FINISHED and just lost its
  // completion callback. Don't re-dispatch finished work — deliver its result.
  const finished = await finishedRun(state);
  if (finished) {
    await deliverFinished(state, finished, reason);
    return;
  }

  const latest = await loadState(rootSessionId);
  if (latest?.status !== "running") return;
  // This job was handled before and came again (its pod went away): what it did stands, and the watchdog sees to the rest.
  if (scheduledAt !== undefined && latest.retriesUsed > scheduledAt) {
    await scheduleWatchdog(rootSessionId, latest.activeSessionId, latest.lastHeartbeatAt + latest.timeoutMs - Date.now());
    return;
  }

  // Nor a run that was cancelled, whatever its row says: the pod that took the stop may not have ended
  // its recovery, and its result may never have come. A pod of the release before notes a cancel as it does an interrupt;
  // there the run's end shows it: failed, with no error or as orphaned (orphan-run-finalizer.ts).
  const stopped = async () => {
    if (await runCancelled(state.activeSessionId)) return true;
    const row = await agentRunRepository.findBySessionId(state.activeSessionId).catch(() => null);
    return row?.status === "failed" && (!row.error || row.error === "orphaned") && (await anyRunStopped([state.activeSessionId]));
  };
  if (await stopped()) {
    await cancelRunRecovery(state.activeSessionId);
    return;
  }
  if (await reportsAgain(latest)) return;

  if (state.retriesUsed >= state.maxRetries) {
    await markExhausted(state, reason);
    return;
  }

  state.retryScheduled = false;
  state.lastHeartbeatAt = latest.lastHeartbeatAt;
  // Kept until a start succeeds or the run ends: a run that reports again stops the next attempt as well.
  state.retryForSilence = latest.retryForSilence ?? false;
  state.retriesUsed += 1;
  state.lastError = reason;
  await saveState(state);

  // The retry's row once written: a start that is refused leaves it failed, not running.
  let retryRow: string | undefined;
  let newSessionId: string;
  const failRetryRow = (error: string) =>
    retryRow ? agentRunRepository.failIfRunning(retryRow, error).catch(() => 0) : 0;
  try {
    if (typeof state.dispatchPayload.orgId !== "string" || !state.dispatchPayload.orgId) {
      await markExhausted(state, "retry dispatch missing orgId");
      return;
    }
    // The original dispatch already persisted the user message. For an
    // approval-mode (twin) re-dispatch tell the run to skip re-persisting it, so a
    // retried tag doesn't duplicate the user's turn (and spawn a branch) in chat.
    // The retry's session is chosen, tied to its root (recovery's state) and given its row (the
    // root's binding: its job, desk canvas and workspace) before dispatch. No link, no run.
    const { dispatchPayload } = state;
    const retry = { sessionId: randomUUID(), conversationId: dispatchPayload.conversationId };
    await mapSessionToRoot(retry.sessionId, state.rootSessionId);
    if (await agentRunRepository.startRetry(state.rootSessionId, retry.sessionId, retry.conversationId)) retryRow = retry.sessionId;
    const redispatchBody = {
      ...dispatchPayload,
      sessionId: retry.sessionId,
      conversationId: retry.conversationId,
      // With no root row to copy, the run start writes the retry's own.
      ...(retryRow ? {} : { __persistedByCaller: false, __skipUserMessagePersist: true }),
      ...(state.sessionContext.responseMode !== "conversation" ? { __skipUserMessagePersist: true } : {}),
    };
    const { runApproval, runMessage, runCard, spacesAgent } = state.sessionContext;
    const started = await runFor(redispatchBody, {
      userId: redispatchBody.userId ? String(redispatchBody.userId) : undefined,
      // The person's approval of the original run, as it was given: the data plane decides whether it still starts one.
      ...(runApproval
        ? { browser: { deviceSignature: runApproval, ...(runMessage ? { signed: { message: runMessage, ...(runCard ? { card: runCard } : {}), ...(spacesAgent ? { spacesAgent } : {}) } } : {}) } }
        : {}),
      spacesAgent,
      // The retry's row holds its own run's marker, not the copied one (its conversation may differ).
      ...(retryRow ? { onTask: async (marker: string) => void (await agentRunRepository.setTask(retry.sessionId, marker)) } : {}),
    });

    if (!started.ok) {
      const err = started.error;
      await failRetryRow(err);
      if (!(await stillToRetry(state))) return;
      if (isSessionLockedFailure(err)) {
        state.retriesUsed = Math.max(0, state.retriesUsed - 1);
        state.lastError = err;
        if (state.dispatchPayload.resumedFromHandoff === true) {
          if (await deferLockContentionRetry(state)) return;
          await markExhausted(state, "session_locked after handoff (lock never released)");
          return;
        }
        const isInteractiveApproval = state.sessionContext.responseMode !== "conversation";
        if (isOneShotScheduledConversation(state.dispatchPayload.conversationId) || isInteractiveApproval || isAgentRunUser(state.dispatchPayload.userId)) {
          // Scheduled run colliding with its own still-running original, OR an
          // approval-mode twin tag (the FIFO's redispatch is conversation-mode
          // only and would drop/miscontextualize it): defer a full-payload
          // re-dispatch. finishedRun exits the loop once the holder
          // finishes.
          if (await deferLockContentionRetry(state, isInteractiveApproval ? INTERACTIVE_LOCK_RETRY_DELAY_MS : LOCK_CONTENTION_RETRY_DELAY_MS)) return;
          await markExhausted(state, "session_locked (lock never released)");
          return;
        }
        state.status = "completed";
        state.retryScheduled = false;
        state.lastHeartbeatAt = Date.now();
        await enqueueLockContentionRun(state).catch((enqueueErr) => {
          log.warn(`[run-recovery] lock contention enqueue failed root=${state.rootSessionId}: ${errMsg(enqueueErr)}`);
        });
        await saveState(state);
        await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
        return;
      }
      if (state.retriesUsed >= state.maxRetries || err === OWN_RUN_NOTE_REFUSED) {
        await markExhausted(state, `retry dispatch failed: ${err}`);
        return;
      }
      state.retryScheduled = true;
      state.lastError = `retry dispatch failed: ${err}`;
      await saveState(state);
      await scheduleDispatch(state, state.lastError, state.retryBackoffMs * state.retriesUsed);
      return;
    }

    newSessionId = started.sessionId;
  } catch (err) {
    const errorMsg = errMsg(err);
    await failRetryRow(errorMsg);
    if (!(await stillToRetry(state))) return;
    if (state.retriesUsed >= state.maxRetries) {
      await markExhausted(state, `retry dispatch exception: ${errorMsg}`);
      return;
    }
    state.retryScheduled = true;
    state.lastError = `retry dispatch exception: ${errorMsg}`;
    await saveState(state);
    await scheduleDispatch(state, state.lastError, state.retryBackoffMs * state.retriesUsed);
    return;
  }

  let ended = false;
  await recordStarted(async () => {
    ended = !(await stillRunning(rootSessionId));
    if (ended) return;
    state.activeSessionId = newSessionId;
    state.lastHeartbeatAt = Date.now();
    if (!state.sessionHistory.includes(newSessionId)) state.sessionHistory.push(newSessionId);
    state.retryScheduled = false;
    state.retryForSilence = false;
    await saveState(state);
  });
  if (ended) {
    await cancelRun(newSessionId, state.dispatchPayload.userId);
    log.info(`[run-recovery] root=${rootSessionId} ended while its retry started — retry ${newSessionId} cancelled`);
    return;
  }
  await recordStarted(() => scheduleWatchdog(rootSessionId, newSessionId, state.timeoutMs));
  log.info(`[run-recovery] Retry dispatched root=${rootSessionId} attempt=${state.retriesUsed}/${state.maxRetries} newSession=${newSessionId}`);
}

/** A recovery job acts as its run: the run's person in its org, or the agent for its own run. */
async function recoveryPrincipal(state: RunRecoveryState): Promise<Principal | null> {
  const { userId, orgId, agentSlug } = state.dispatchPayload;
  if (!userId || !orgId) return null;
  return isAgentRunUser(userId) ? agentPrincipal(orgId, agentSlug, state.activeSessionId) : userPrincipal(userId, orgId);
}

async function processRecoveryJob(job: Job<RunRecoveryJobData>, token?: string): Promise<void> {
  const state = await loadState(job.data.rootSessionId);
  const principal = state ? await recoveryPrincipal(state) : null;
  const running: RunningJob = { jobId: job.id };
  await runningJob.run(running, () => (principal ? runAs(principal, () => processRecoveryJobAs(job)) : processRecoveryJobAs(job)));
  running.jobId = undefined;
  if (!running.again) return;
  await job.updateData(running.again.data);
  await job.moveToDelayed(Date.now() + running.again.delayMs, token);
  throw new DelayedError();
}

async function processRecoveryJobAs(job: Job<RunRecoveryJobData>): Promise<void> {
  const data = job.data;

  if (data.type === "dispatch") {
    await dispatchRetry(data.rootSessionId, data.reason, data.retriesUsed);
    return;
  }

  const state = await loadState(data.rootSessionId);
  if (!state || state.status !== "running") return;

  if (state.activeSessionId !== data.sessionId) return; // stale watchdog

  const age = Date.now() - state.lastHeartbeatAt;
  if (age < state.timeoutMs) {
    await scheduleWatchdog(state.rootSessionId, state.activeSessionId, state.timeoutMs - age);
    return;
  }

  if (await isRunWaitingInQueue(state.activeSessionId).catch(() => false)) {
    log.info(`[run-recovery] root=${state.rootSessionId} session=${state.activeSessionId} is still waiting in the run queue — not retrying`);
    // Its silence counts from when it leaves the queue.
    await touchRunRecovery(state.activeSessionId);
    await scheduleWatchdog(state.rootSessionId, state.activeSessionId, state.timeoutMs);
    return;
  }

  if (state.retriesUsed >= state.maxRetries && !(await finishedRun(state))) {
    await markExhausted(state, "no heartbeat before timeout");
    return;
  }

  if (!(await stillRunning(state.rootSessionId))) return;

  if (state.retryScheduled) {
    // Ignored when the retry is there; put back when it was lost (a restart between the two writes).
    await scheduleDispatch(state, state.lastError ?? "no heartbeat before timeout", state.retryBackoffMs);
    return;
  }

  state.retryScheduled = true;
  state.retryForSilence = true;
  state.lastError = "no heartbeat before timeout";
  await saveState(state);
  await scheduleDispatch(state, "no heartbeat before timeout", state.retryBackoffMs * (state.retriesUsed + 1));
}

/**
 * Re-arm watchdogs from the durable Redis state on startup.
 *
 * The recovery state (status="running", lastHeartbeatAt, timeoutMs, …) lives in
 * Redis and survives a restart, but the WATCHDOG is a BullMQ delayed job — and
 * during deploy churn the worker can lose its lock, the watchdog job stalls,
 * and BullMQ marks it `failed: job stalled more than allowable limit` and
 * removes it (removeOnFail). The run then never gets its retry → silent drop
 * (prod: run ff9d59a9 on 2026-06-09T08:22, killed by the 08:09 SIGTERM, watchdog
 * dead-lettered, no recovery). The Redis state is the source of truth, so on
 * startup we scan it and re-schedule a watchdog for every still-running
 * recovery. Idempotent: a live watchdog with the same jobId is deduped by
 * BullMQ; a lost one is recreated.
 */
// Max heartbeat age for a `running` recovery state to still be re-armed on
// startup. A state stuck `running` (its completion was never acked) would
// otherwise be RE-DISPATCHED on every restart — resurrecting an already-finished
// task with no user trigger. Incident 2026-06-11: a deploy re-armed 38 stale
// states → dozens of old sessions re-ran (PRs re-created, sandboxes re-spun).
// Anything older than this is marked `exhausted` instead of re-fired.
const MAX_REARM_AGE_MS = Number(process.env["RUN_RECOVERY_MAX_REARM_AGE_MS"] ?? 60 * 60 * 1000); // 1h

// Emergency kill switch — set RUN_RECOVERY_PURGE_ON_START=true and deploy to
// PURGE all recovery state on boot (stops a runaway re-dispatch loop when you
// can't reach Redis directly). Remove the env on the next deploy.
const PURGE_ON_START = process.env["RUN_RECOVERY_PURGE_ON_START"] === "true";

/** Delete ALL run-recovery state keys. One-shot emergency cleanup. */
async function purgeAllRecoveryState(): Promise<void> {
  const conn = redisService.getConnection();
  let purged = 0;
  try {
    for (const prefix of [RECOVERY_PREFIX, SESSION_TO_ROOT_PREFIX]) {
      let cursor = "0";
      do {
        const [next, keys] = await conn.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
        cursor = next;
        if (keys.length > 0) {
          await conn.del(...keys);
          purged += keys.length;
        }
      } while (cursor !== "0");
    }
    log.warn(`[run-recovery] PURGE_ON_START: deleted ${purged} recovery key(s) — nothing will re-arm this boot. Unset RUN_RECOVERY_PURGE_ON_START after this deploy.`);
  } catch (err) {
    log.error("[run-recovery] purge failed:", errMsg(err));
  }
}

async function rearmRunningRecoveries(): Promise<void> {
  const conn = redisService.getConnection();
  const pattern = `${RECOVERY_PREFIX}*`;
  let cursor = "0";
  let running = 0;
  let rearmed = 0;
  let expired = 0;
  try {
    do {
      const [next, keys] = await conn.scan(cursor, "MATCH", pattern, "COUNT", 200);
      cursor = next;
      for (const key of keys) {
        const rootSessionId = key.slice(RECOVERY_PREFIX.length);
        const state = await loadState(rootSessionId);
        if (!state || state.status !== "running") continue;
        running++;
        const age = Date.now() - state.lastHeartbeatAt;
        // Strongest guard: if the run actually FINISHED (result marker in GCS)
        // but its completion callback was lost, never re-dispatch it: its result
        // is delivered (deliverFinished), or, when that is long ago, it is only
        // marked completed. This is the direct fix for the boot re-arm
        // resurrecting completed runs (2026-06-11).
        if (await finishedRun(state)) {
          // A step of Spaces still waits for its answer, however old.
          const { resultForwardUrl } = state.sessionContext;
          if (age > MAX_REARM_AGE_MS && !(resultForwardUrl && spacesResultRoute(resultForwardUrl))) {
            await markCompleted(state);
            expired++;
          } else {
            await scheduleDispatch(state, state.lastError ?? "no heartbeat before timeout", 1_000);
            rearmed++;
          }
          continue;
        }
        // Guard against resurrecting a state that's been `running` far too long
        // (its completion ack was lost). Re-dispatching it re-runs a finished
        // task. Mark it exhausted so it can never re-fire on this or any future
        // restart.
        if (age > MAX_REARM_AGE_MS) {
          state.status = "exhausted";
          state.retryScheduled = false;
          state.lastError = `stale on startup re-arm (heartbeat ${Math.round(age / 60000)}m old) — not resurrected`;
          await saveState(state);
          await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
          await tellWaitingStep(state, "The run ended without an answer.");
          expired++;
          continue;
        }
        // Fire after the remaining timeout window; clamp so a long-stale run
        // (heartbeat older than timeoutMs) gets checked almost immediately.
        const remaining = Math.max(1_000, state.timeoutMs - age);
        await scheduleWatchdog(state.rootSessionId, state.activeSessionId, remaining);
        rearmed++;
      }
    } while (cursor !== "0");
    if (running > 0) {
      log.info(`[run-recovery] Startup re-arm: re-scheduled ${rearmed}/${running} running recoveries (${expired} stale → exhausted)`);
    }
  } catch (err) {
    log.error("[run-recovery] Startup re-arm scan failed:", errMsg(err));
  }
}

export function initRunRecoveryWorker(): void {
  if (worker) return;
  worker = new Worker<RunRecoveryJobData>(QUEUE_NAME, processRecoveryJob, {
    connection: redisService.getConnection(),
    concurrency: 3,
    // Tolerate transient stalls during deploy/restart churn before failing a
    // job — a single missed lock-renewal (which happens on graceful shutdown)
    // shouldn't dead-letter a watchdog. The startup re-arm scan below is the
    // durable backstop, but this avoids losing the job in the first place.
    maxStalledCount: 3,
  });

  worker.on("failed", (job, err) => {
    log.error(`[run-recovery] Job ${job?.id} failed:`, err.message);
  });

  worker.on("error", (err) => {
    log.error("[run-recovery] Worker error:", err.message);
  });

  // Emergency: purge all recovery state instead of re-arming (runaway loop).
  // Otherwise re-arm any in-flight recoveries whose BullMQ watchdog was lost
  // across a restart. Fire-and-forget — never block worker startup.
  if (PURGE_ON_START) {
    void purgeAllRecoveryState();
  } else {
    void rearmRunningRecoveries();
  }

  log.info("[run-recovery] Worker started");
}

export async function closeRunRecoveryWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = undefined;
  }
  if (queue) {
    await queue.close();
    queue = undefined;
  }
}

export async function registerRunRecovery(params: {
  rootSessionId: string;
  maxRetries: number;
  timeoutMs: number;
  retryBackoffMs: number;
  dispatchPayload: RecoveryDispatchPayload;
  sessionContext: RecoverySessionContext;
}): Promise<void> {
  // Redis holds the run's own markers, never its text: a retry starts again with them.
  const dispatchPayload = await withRunMarkers(params.rootSessionId, params.dispatchPayload);
  const sessionContext = await withRunMarkers(params.rootSessionId, params.sessionContext);
  const state: RunRecoveryState = {
    rootSessionId: params.rootSessionId,
    activeSessionId: params.rootSessionId,
    status: "running",
    retriesUsed: 0,
    maxRetries: Math.max(0, params.maxRetries),
    timeoutMs: Math.max(30_000, params.timeoutMs),
    retryBackoffMs: Math.max(1_000, params.retryBackoffMs),
    lastHeartbeatAt: Date.now(),
    retryScheduled: false,
    lastError: null,
    // Stamp one stable idempotency key onto every retry dispatch so xyne-claw
    // skips re-execution if the original run already completed.
    dispatchPayload: { ...dispatchPayload, idempotencyKey: dispatchPayload.idempotencyKey ?? params.rootSessionId },
    sessionContext,
    sessionHistory: [params.rootSessionId],
  };

  await saveState(state);
  await mapSessionToRoot(params.rootSessionId, params.rootSessionId);
  await scheduleWatchdog(params.rootSessionId, params.rootSessionId, state.timeoutMs);
}

export async function touchRunRecovery(sessionId: string): Promise<void> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return;
  const state = await loadState(rootSessionId);
  if (!state || state.status !== "running") return;

  state.lastHeartbeatAt = Date.now();
  await saveState(state);
}

export type RunRecoveryCallbackDisposition = "untracked" | "active_initial" | "active_continuation" | "stale";

/** Another attempt's result is this run's, or was; when recovery gave up there is no other, and a late one still counts. */
export async function isReplacedRun(sessionId: string): Promise<boolean> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  const state = rootSessionId ? await loadState(rootSessionId) : null;
  return !!state && state.status !== "exhausted" && (state.status === "completed" || state.activeSessionId !== sessionId);
}

/** Classify callback ownership without mutating recovery state. */
export async function classifyRunRecoveryCallback(sessionId: string): Promise<RunRecoveryCallbackDisposition> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return "untracked";
  const state = await loadState(rootSessionId);
  if (!state) return "untracked";
  if (state.status !== "running" || state.activeSessionId !== sessionId) return "stale";
  return state.retriesUsed > 0 || state.sessionHistory.some((attemptId) => attemptId !== state.rootSessionId)
    ? "active_continuation"
    : "active_initial";
}

export async function handleRunCompletion(sessionId: string, status: "completed" | "failed", error?: string): Promise<{ retried: boolean; exhausted: boolean; rootSessionId: string; retriesUsed: number; maxRetries: number; terminalDrop?: boolean; stale?: boolean } | null> {
  const rootSessionId = await getRecoveryRootSessionId(sessionId);
  if (!rootSessionId) return null;

  const state = await loadState(rootSessionId);
  if (!state) return null;

  // A callback from a superseded physical attempt, or a duplicate callback
  // after terminal settlement, must not settle or deliver the logical root.
  if (state.status !== "running" || state.activeSessionId !== sessionId) {
    log.info(
      `[run-recovery] ignoring stale callback root=${rootSessionId} callbackSession=${sessionId} activeSession=${state.activeSessionId} callbackStatus=${status} recoveryStatus=${state.status}`,
    );
    return {
      retried: false,
      exhausted: state.status === "exhausted",
      rootSessionId,
      retriesUsed: state.retriesUsed,
      maxRetries: state.maxRetries,
      terminalDrop: true,
      stale: true,
    };
  }

  if (status === "completed") {
    state.status = "completed";
    state.lastError = null;
    state.retryScheduled = false;
    state.lastHeartbeatAt = Date.now();
    await saveState(state);
    await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
    await endRows(state, "replaced by a retry", sessionId);
    return { retried: false, exhausted: false, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
  }

  // The run has ended: the retry is for that now.
  state.retryForSilence = false;

  if (state.status !== "running") {
    return { retried: false, exhausted: state.status === "exhausted", rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
  }

  // Refusals a retry cannot fix: exhaust now rather than spending three
  // attempts re-hitting the same guard and then blaming "interruptions".
  if (status === "failed" && isNonRetryableFailure(error)) {
    await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
    await getQueue().getJob(dispatchJobId(state.rootSessionId)).then((job) => (job ? job.remove() : undefined)).catch(() => {});
    await markExhausted(state, error ?? "non-retryable failure");
    return { retried: false, exhausted: true, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries, terminalDrop: true };
  }

  if (status === "failed" && isSandboxUnavailableFailure(error)) {
    state.lastError = error ?? null;
    await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
    if (await deferSandboxRetry(state)) {
      return { retried: true, exhausted: false, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
    }
    await markExhausted(state, "sandbox_unavailable (no write capacity after max deferrals)");
    return { retried: false, exhausted: true, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries, terminalDrop: true };
  }

  if (status === "failed" && isSessionLockedFailure(error)) {
    state.lastError = error ?? null;
    if (state.dispatchPayload.resumedFromHandoff === true) {
      await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
      if (await deferLockContentionRetry(state)) {
        return { retried: true, exhausted: false, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
      }
      await markExhausted(state, "session_locked after handoff (lock never released)");
      return { retried: false, exhausted: true, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries, terminalDrop: true };
    }
    // Re-dispatch (replaying the FULL original payload) rather than queue into
    // the mid-run FIFO, for the cases that FIFO can't serve:
    //   - one-shot scheduled convIds — no inbound message ever drains that FIFO.
    //   - approval-mode Digital Twin runs — enqueueLockContentionRun /
    //     redispatchQueuedMessage rebuild a CONVERSATION-mode context, so a twin
    //     follow-up tag routed through the FIFO would lose its approval mode +
    //     per-turn mention context. WORSE, enqueueLockContentionRun no-ops for
    //     non-conversation mode, so before this a second rapid tag on the same
    //     thread was silently DROPPED (marked completed, never retried, no
    //     draft). Deferred re-dispatch keeps the twin-safe payload and lets the
    //     tag deliver once the lock frees — fast, since the holder is a live run.
    //   - an agent's own runs: their conversation is private to the run, and no message in it drains that FIFO.
    const isInteractiveApproval = state.sessionContext.responseMode !== "conversation";
    if (isOneShotScheduledConversation(state.dispatchPayload.conversationId) || isInteractiveApproval || isAgentRunUser(state.dispatchPayload.userId)) {
      await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
      // The attempt that found it busy isn't one of the run's tries.
      state.retriesUsed = Math.max(0, state.retriesUsed - 1);
      const delayMs = isInteractiveApproval ? INTERACTIVE_LOCK_RETRY_DELAY_MS : LOCK_CONTENTION_RETRY_DELAY_MS;
      if (await deferLockContentionRetry(state, delayMs)) {
        return { retried: true, exhausted: false, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
      }
      await markExhausted(state, "session_locked (lock never released)");
      return { retried: false, exhausted: true, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries, terminalDrop: true };
    }
    state.status = "completed";
    state.retryScheduled = false;
    state.lastHeartbeatAt = Date.now();
    const recovered = await enqueueLockContentionRun(state).catch((err) => {
      log.warn(`[run-recovery] lock contention enqueue failed root=${state.rootSessionId}: ${errMsg(err)}`);
      return false;
    });
    await saveState(state);
    await removeWatchdog(state.rootSessionId, state.activeSessionId).catch(() => {});
    return {
      retried: false,
      exhausted: false,
      rootSessionId,
      retriesUsed: state.retriesUsed,
      maxRetries: state.maxRetries,
      ...(!recovered ? { terminalDrop: true } : {}),
    };
  }

  state.lastError = error ?? null;
  state.lastHeartbeatAt = Date.now();

  if (state.retriesUsed >= state.maxRetries) {
    await markExhausted(state, error ?? "run failed", true);
    return { retried: false, exhausted: true, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
  }

  if (!state.retryScheduled) {
    state.retryScheduled = true;
    await saveState(state);
    await scheduleDispatch(state, error ?? "run failed", state.retryBackoffMs * (state.retriesUsed + 1));
  } else {
    await saveState(state);
  }

  return { retried: true, exhausted: false, rootSessionId, retriesUsed: state.retriesUsed, maxRetries: state.maxRetries };
}
