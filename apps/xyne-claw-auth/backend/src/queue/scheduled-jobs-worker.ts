import { randomUUID } from "node:crypto";
import { DelayedError, UnrecoverableError, Worker, type Job } from "bullmq";
import { redisService } from "../redis.js";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { ensureUserExists, resolveCanonicalUserIdOrSelf, userIdAliasesFor } from "../lib/users-jit.js";
import { resolveAgentProviderConfigs } from "../lib/agent-provider-config.js";
import { resolveFastMode } from "../lib/fast-mode.js";
import { registerRunRecovery, type RecoverySessionContext } from "./run-recovery-worker.js";
import type { ScheduledJobData } from "./scheduled-jobs-queue.js";
import {
  admitAutomationRun,
  agentRunQueueKey,
  rebindAutomationRun,
  releaseAutomationRun,
  WRITE_AUTOMATION_MAX_CONCURRENT,
  isWriteAutomationAgent,
} from "../lib/agent-run-queue.js";

import { createLogger } from "../logger.js";
import { isRetiredReplyMode } from "../lib/retired-delivery.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";
import { runFor } from "../lib/run-control.js";
import { recordRunTask } from "../lib/chat-run-record.js";
import { JOB_APPROVAL_ENDED } from "../lib/start-run.js";
import { claimAtCreation } from "../acl/policies/conversation.js";
import { errMsg } from "../lib/errors.js";
import { isAgentRunUser } from "../lib/agent-owned-run.js";
import { runAs } from "../acl/principal.js";
import { agentPrincipal, servicePrincipal, userPrincipal } from "../acl/identity.js";
import { runErrorClass } from "../lib/run-error-class.js";
const log = createLogger("scheduled-jobs-worker");

let worker: Worker<ScheduledJobData> | undefined;

const WRITE_SLOT_RETRY_MS = 30_000;

async function processJob(job: Job<ScheduledJobData>, token?: string): Promise<void> {
  const { scheduledJobId, agentSlug } = job.data;

  log.info(`[scheduler] Firing job ${scheduledJobId} (agent: ${agentSlug})`);

  // The scheduler reads only whose job this is (acl/models/agent-views.ts); the job then runs as
  // its owner, the row's own user and org, never the queue payload's.
  const owner = await runAs(servicePrincipal("scheduler"), () =>
    prisma.scheduledJob.findUnique({ where: { id: scheduledJobId }, select: { userId: true, orgId: true, agentSlug: true } }));
  if (!owner) {
    log.info(`[scheduler] Job ${scheduledJobId} is missing, skipping`);
    return;
  }
  // Normalize the owner's id once: the dispatch payload, run/chat persistence, and the
  // session token the runtime mints all key on Claw's canonical id.
  const userId = await resolveCanonicalUserIdOrSelf(owner.userId);
  const principal = isAgentRunUser(owner.userId)
    ? agentPrincipal(owner.orgId, owner.agentSlug)
    : await userPrincipal(userId, owner.orgId, [owner.userId]);
  await runAs(principal, () => fireJob(job, userId, token));
}

async function fireJob(job: Job<ScheduledJobData>, userId: string, token?: string): Promise<void> {
  const { scheduledJobId, agentSlug, channelId, conversationId } = job.data;

  // Verify the job is still active
  const row = await prisma.scheduledJob.findUnique({ where: { id: scheduledJobId } });
  if (!row || row.status !== "active") {
    log.info(`[scheduler] Job ${scheduledJobId} is ${row?.status ?? "missing"}, skipping`);
    return;
  }
  if (isRetiredReplyMode(row.replyMode)) {
    log.error(`[scheduler] Job ${scheduledJobId} not dispatched: the chat it answers in is no longer supported`);
    await prisma.scheduledJobRun.create({
      data: { scheduledJobId, status: "failed", error: runErrorClass("the job's delivery target is no longer supported"), completedAt: new Date() },
    });
    throw new UnrecoverableError(`job ${scheduledJobId} answers in a chat that is no longer supported`);
  }

  // Read the prompt/context LIVE from the DB row rather than the BullMQ job
  // payload. For cron jobs the payload's task/context is baked into the
  // repeatable-job template at enqueue time, so an in-place edit via
  // PATCH /scheduled-jobs/:id (or the scheduled-job-control "update" action)
  // would otherwise never take effect. Sourcing them from the freshly-loaded
  // row makes prompt edits a pure DB write with no Redis re-bind and keeps the
  // runtime in sync with what the dashboard shows.
  const task = row.task;
  const context = row.context ?? undefined;

  // JIT-mirror the owning user from Spaces if needed. Without this, a job
  // that was scheduled by a user who later lost their claw_auth row (or
  // never had one — e.g. job restored from a backup) would fail at the
  // FK-bound writes downstream.
  await ensureUserExists(userId, "scheduled-job").catch((err) => {
    log.warn(`[scheduler] ensureUserExists(${userId}) failed:`, err instanceof Error ? err.message : err);
  });

  // Fire the agent via the local /run endpoint
  const callbackUrl = `${CONFIG.internalUrl}/claw/api/v1/scheduled-jobs/${scheduledJobId}/result`;

  // Use a unique conversationId per run so the agent gets a fresh session
  // instead of resuming the thread's ongoing conversation. The data plane relies on
  // this exact form (`scheduled_<jobId>_<fire ms>`): a run under the job's delegation
  // starts only in a conversation of that job (devices.rs, is_job_conversation).
  const scheduledFireTs = Date.now();
  const runConversationId = `scheduled_${scheduledJobId}_${scheduledFireTs}`;
  // Chosen here, not by the run start: the AgentRun row naming the job is written under it before
  // dispatch, so the result callback can always tie the run to this job (scheduled-jobs.ts isJobRun).
  const sessionId = randomUUID();
  const idempotencyKey = `scheduled_${scheduledJobId}_${scheduledFireTs}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);
  // The run's task and context are exactly the job's own: the user's delegation for this job
  // (signed in the Claw UI) covers their SHA-256, and the data plane compares them on every fire.
  // What claw adds about the run being scheduled goes in additionalInstructions.
  const scheduledContext = context?.trim() || undefined;
  const scheduledInstructions = [
    "## Scheduled Job",
    "This is an automated scheduled task — NOT a reply to a user message.",
    "Execute the task below independently. Do not reference or respond to previous messages in the thread.",
  ].join("\n");

  // Look up the agent's JSONB config so xyne-claw can enable per-agent
  // features that read from it: memoryEnabled (memory-search tool),
  // toolPermissions (per-tool deny/ask), skillTriggers, promptInjections,
  // and custom-tool config values. Without this, those features silently
  // default to "off"/"allow" for every cron/once run.
  // Lookup is best-effort — if the row is gone, we still fire without it
  // rather than failing the job (matches the loose-coupling style of the
  // rest of this worker).
  const agentRow = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId: row.orgId, slug: agentSlug } },
    select: { id: true, config: true, orgId: true, spacesAppId: true, spacesAppUserId: true },
  }).catch((err) => {
    log.warn(`[scheduler] agent lookup failed for ${agentSlug}:`, err instanceof Error ? err.message : err);
    return null;
  });

  // Resolve the agent's configured provider so a scheduled run uses the same
  // (premium) model a human chat would — not the platform default. Headless:
  // agent-level creds only, honoring the agent's provider order.
  // Best-effort — if the row is gone we fire without it (platform default).
  const { providerConfigs, providerOrder, parent: providerParent } = agentRow
    ? await resolveAgentProviderConfigs(agentRow, { headlessBulk: true })
    : { providerConfigs: {}, providerOrder: [] as string[], parent: undefined as string | undefined };
  const fastModeEnabled = await resolveFastMode(runConversationId, agentSlug, agentRow?.config);

  const progressUrl = `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`;
  const dispatchPayload = {
    userId,
    task: task.trim(),
    ...(scheduledContext ? { context: scheduledContext } : {}),
    additionalInstructions: scheduledInstructions,
    agentSlug,
    orgId: row.orgId,
    channelId: channelId ?? "",
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    sessionId,
    conversationId: runConversationId,
    traceId: runConversationId,
    callbackUrl,
    progressUrl,
    idempotencyKey,
    detached: true,
    // Marks the run as scheduler-triggered: xyne-claw strips the
    // schedule-task tool for these runs (self-scheduling ban — see
    // run.ts). The conversationId "scheduled_" prefix is the fallback
    // signal for the same check.
    eventType: "scheduled_job",
    // Thread the row id into the run so the scheduledJobControl tool can
    // resolve jobId:"current" (xyne-claw run.ts puts it on tool meta).
    scheduledJobId,
    // We persist the user ChatMessage and AgentRun ourselves (with the
    // correct triggerSource: "scheduled"). Without this flag, the run start
    // also inserts an AgentRun for the same sessionId — tagged "spaces" — and
    // our insert then loses the race with a P2002 unique-constraint error
    // (~19/hour in prod), mislabeling every scheduled run as "spaces" in the
    // Control Center. Mirrors how /agent-chat opts out (see run.ts).
    __persistedByCaller: true,
    ...(agentRow?.config ? { agentConfig: agentRow.config as Record<string, unknown> } : {}),
    // Primary provider — the pod keys its model off `provider` (defaults to
    // "spaces"/kimi when unset). Without this, scheduled runs used the platform default
    // regardless of the agent's configured provider.
    ...(providerParent ? { provider: providerParent } : {}),
    ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
    ...(providerOrder.length > 1 ? { providerOrder } : {}),
    fastMode: fastModeEnabled,
  };

  const runCapped = isWriteAutomationAgent(agentRow?.config);
  const runQueueKey = agentRunQueueKey(row.orgId, agentSlug);
  const runSlotId = `scheduled:${job.id ?? scheduledJobId}`;
  if (runCapped && !(await admitAutomationRun(runQueueKey, runSlotId))) {
    log.info(`[scheduler] Job ${scheduledJobId} waiting: ${runQueueKey} already has ${WRITE_AUTOMATION_MAX_CONCURRENT} write-enabled runs`);
    await job.moveToDelayed(Date.now() + WRITE_SLOT_RETRY_MS, token);
    throw new DelayedError();
  }

  try {
    // The run's conversation is the job owner's (acl/policies/conversation.ts), claimed once the
    // fire has its write slot: a delayed fire claims nothing.
    const ownerIds = isAgentRunUser(userId) ? [userId] : await userIdAliasesFor(userId);
    if (!(await claimAtCreation({ userId, ids: ownerIds, orgId: row.orgId, agentSlug, id: runConversationId, kind: "scheduled" }))) {
      log.error(`[scheduler] Job ${scheduledJobId} not dispatched: its run conversation ${runConversationId} is held by another user`);
      await prisma.scheduledJobRun.create({
        data: { scheduledJobId, status: "failed", error: runErrorClass("run conversation held by another user"), completedAt: new Date() },
      });
      throw new UnrecoverableError(`run conversation ${runConversationId} is not the job owner's`);
    }
    // No row, no run: a run that can't be tied to its job is not dispatched, and BullMQ retries the fire.
    await agentRunRepository.start({
      sessionId,
      userId,
      agentSlug,
      orgId: row.orgId,
      triggerSource: "scheduled",
      task: "",
      conversationId: runConversationId,
      scheduledJobId,
      ...(channelId ? { channelId } : {}),
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
      fastMode: fastModeEnabled,
    });
  } catch (err) {
    if (runCapped) await releaseAutomationRun(runQueueKey, runSlotId);
    throw err;
  }

  let body: { success: boolean; sessionId?: string; task?: string; error?: string };
  try {
    const started = await runFor(dispatchPayload, {
      userId: dispatchPayload.userId ? String(dispatchPayload.userId) : undefined,
      onTask: (marker, command) => recordRunTask({ sessionId, userId }, marker, command),
    });
    body = started.ok ? { success: true, sessionId: started.sessionId, task: started.task } : { success: false, error: started.error };
  } catch (err) {
    if (runCapped) await releaseAutomationRun(runQueueKey, runSlotId);
    await agentRunRepository.failIfRunning(sessionId, errMsg(err)).catch(() => {});
    throw err;
  }

  if (runCapped) {
    if (body.success && body.sessionId) await rebindAutomationRun(runQueueKey, runSlotId, body.sessionId);
    else await releaseAutomationRun(runQueueKey, runSlotId);
  }

  if (!body.success) {
    await agentRunRepository.failIfRunning(sessionId, body.error ?? "unknown").catch(() => {});
    // Persist failed run
    await prisma.scheduledJobRun.create({
      data: {
        scheduledJobId,
        sessionId,
        status: "failed",
        error: runErrorClass(body.error ?? "unknown"),
        completedAt: new Date(),
      },
    });
    // An ended approval stays ended until its owner approves again: don't retry this fire.
    if (body.error === JOB_APPROVAL_ENDED) throw new UnrecoverableError(body.error);
    throw new Error(`/run failed: ${body.error ?? "unknown"}`);
  }

  // Persist started run with sessionId
  await prisma.scheduledJobRun.create({
    data: {
      scheduledJobId,
      sessionId: body.sessionId ?? null,
      status: "started",
    },
  });

  if (body.sessionId) {
    await chatMessageRepository.create({
      conversationId: runConversationId,
      agentSlug,
      userId,
      role: "user",
      content: body.task ?? "",
      status: "completed",
      orgId: agentRow?.orgId ?? row.orgId ?? null,
    }).catch((e) => log.warn(`[scheduler] ChatMessage.create failed:`, e instanceof Error ? e.message : e));

    const bot: BotRef = { clawAgentId: agentRow?.id ?? "", workspaceId: row.workspaceId ?? null };
    const botUserId = agentRow ? ((await getAgentBotAuth(bot.clawAgentId, bot.workspaceId))?.botUserId ?? "") : "";
    const recoveryCtx: RecoverySessionContext = {
      mentionedUserId: botUserId,
      senderId: userId,
      // Display name, not the canonical id — senderName is rendered to humans.
      senderName: await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })
        .then((u) => (u?.name ?? "").trim() || u?.email || userId)
        .catch(() => userId),
      channelId: channelId ?? "",
      channelName: channelId ?? "",
      conversationId: conversationId ?? runConversationId,
      task,
      ...(agentRow ? { agentId: agentRow.id, agentOrgId: agentRow.orgId ?? null } : {}),
      agentSlug,
      responseMode: "conversation",
      bot,
      spacesAppId: agentRow?.spacesAppId ?? "",
      spacesAppUserId: botUserId,
      ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    };
    await registerRunRecovery({
      rootSessionId: body.sessionId,
      maxRetries: CONFIG.runRecoveryMaxRetries,
      timeoutMs: CONFIG.runRecoveryTimeoutMs,
      retryBackoffMs: CONFIG.runRecoveryBackoffMs,
      dispatchPayload,
      sessionContext: recoveryCtx,
    }).catch((e) => log.warn(`[scheduler] registerRunRecovery failed for ${body.sessionId}:`, e instanceof Error ? e.message : e));
  }

  log.info(`[scheduler] Job ${scheduledJobId} → session ${body.sessionId}`);

  // Update tracking
  const isOnce = row.type === "once";
  await prisma.scheduledJob.update({
    where: { id: scheduledJobId },
    data: {
      lastRunAt: new Date(),
      runCount: { increment: 1 },
      ...(isOnce ? { status: "completed" } : {}),
      // Check maxRuns for cron
      ...(!isOnce && row.maxRuns != null && row.runCount + 1 >= row.maxRuns
        ? { status: "completed" }
        : {}),
    },
  });
}

export function initScheduledJobsWorker(): Worker<ScheduledJobData> {
  if (worker) return worker;

  worker = new Worker<ScheduledJobData>("agent-scheduled-jobs", processJob, {
    connection: redisService.getConnection(),
    concurrency: 5,
  });

  worker.on("failed", (job, err) => {
    log.error(`[scheduler] Job ${job?.data.scheduledJobId ?? job?.id} failed:`, err.message);
  });

  worker.on("error", (err) => {
    log.error("[scheduler] Worker error:", err.message);
  });

  log.info("[scheduler] Worker started");

  return worker;
}

export async function closeWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = undefined;
  }
}
