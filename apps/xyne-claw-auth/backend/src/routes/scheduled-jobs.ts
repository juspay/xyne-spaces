/**
 * Scheduled jobs — CRUD + result callback.
 *
 * POST   /scheduled-jobs           — create a scheduled job
 * GET    /scheduled-jobs            — list jobs (filter by userId, status)
 * GET    /scheduled-jobs/:id        — get single job
 * DELETE /scheduled-jobs/:id        — cancel a job
 * POST   /scheduled-jobs/:id/reschedule — a running agent asks to move a job; its owner approves on a card
 * POST   /scheduled-jobs/:id/result — callback from xyne-claw after scheduled run
 */

import { type RunAttachment } from "../lib/delivered-files.js";
import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { clawMetricsFields } from "../repositories/agentRunRepository.js";
import { botFiles, spacesAppFetch, spacesBot } from "../surfaces/spaces/client.js";
import { postAgentMessage } from "../surfaces/spaces/post-message.js";
import { getRequesterId, getOrgId } from "../middleware/agent-acl.js";
import { getRequesterAliases, matchesAuthenticatedUserId } from "../middleware/pin-user-id-param.js";
import { resolveCanonicalUserIdOrSelf, spacesUserIdForClawUser, userIdAliasesFor } from "../lib/users-jit.js";
import { assertCanControlScheduledJob } from "./scheduled-jobs-auth.js";
import { runErrorClass } from "../lib/run-error-class.js";
import { requireRuntime } from "../lib/service-assertion.js";
import { requireAgentRun, requireResultToken, resultRun } from "../middleware/require-auth.js";
import type { SessionTokenPayload } from "../lib/session-tokens.js";
import type { CallbackOutcome } from "../lib/run-callbacks.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import { clawSessionToken } from "../lib/spaces-session.js";
import { resolveAgentSpacesAuth } from "../surfaces/spaces/user-auth.js";
import { expandSpacesMentions, resolveUnboundMentions } from "xyne-claw-shared/mcp/mention-transform";
import { cleanSpacesAnswer, friendlyRunError } from "../lib/answer-cleanup.js";
import { buildSpacesMentionLookups } from "../lib/mention-lookups.js";
import {
  enqueueDelayedJob,
  enqueueCronJob,
  cancelJob,
  cancelCronJob,
  type ScheduledJobData,
} from "../queue/scheduled-jobs-queue.js";
import { cancelRunRecovery, handleRunCompletion, isReplacedRun } from "../queue/run-recovery-worker.js";
import { anyRunStopped } from "../lib/brain-run-stops.js";
import { deliverToJobThread } from "../lib/scheduled-job-card.js";
import { buildJobRescheduleFlow, buildScheduledJobApprovalFlow, withSpacesAppId } from "xyne-claw-shared";
// cron-parser v4 is CJS (`module.exports = CronParser`). Node's native ESM
// loader can't statically detect named exports from that pattern, so a
// `import { parseExpression } from "cron-parser"` throws at runtime even
// though the .d.ts file claims the export exists. Default-import the
// module object and pull the static method off it.
import cronParser from "cron-parser";

import { asyncHandler, ok, badRequest, conflict, forbidden, notFound, HttpError } from "../lib/http.js";

import { closeRunOfFormerMember } from "../services/ended-membership.js";
import { createLogger } from "../logger.js";
import { isRetiredReplyMode } from "../lib/retired-delivery.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";
import { revealAnswerKeepFiles } from "../lib/reveal-answer.js";
import { sealCard } from "../lib/card-signing.js";
import { guard } from "../acl/guard.js";
import { AGENT_RUN_USER, isAgentRunUser } from "../lib/agent-owned-run.js";
import { resolveSessionContext } from "../lib/session-context.js";
import { storeText } from "../lib/data-plane.js";
import { JOB_TEXTS, jobTextHash } from "../lib/scheduled-job-approval.js";
import { MIN_ONCE_DELAY_MS, ist, queueAtSavedTime, timeInWords, timeOf } from "../lib/scheduled-job-time.js";
import { ROW_ID, TextInput, newRowId, textSource } from "./texts.js";
import { isPerson, principalOf } from "../acl/principal.js";
import * as job from "../acl/policies/scheduled-job.js";
import { channel, conversation, workspace } from "../acl/policies/spaces-target.js";

const log = createLogger("scheduled-jobs");
const { parseExpression } = cronParser;

const router = Router();

// A request with no user on it is a runtime tool's call, which sends its run's
// token: requireAgentRun makes the run's user the requester (and req.session its
// run and agent), so no handler takes a user from the body. A job's result
// carries its run's token on its own route (requireResultToken).
router.use((req, res, next) => {
  if (getRequesterId(req)) return next();
  if (req.method === "POST" && /^\/[^/]+\/result$/.test(req.path)) return next();
  requireAgentRun(req, res, next).catch(next);
});

/**
 * Read the `xyne_last_workspace` cookie to determine which Spaces workspace
 * the request is scoped to. Used to capture workspaceId on scheduled-job
 * create so we can pass it to Spaces' app API at result-delivery time.
 */
function readWorkspaceCookie(req: Request): string | undefined {
  const cookie = req.headers.cookie ?? "";
  const match = cookie.match(/(?:^|;\s*)xyne_last_workspace=([^;]*)/);
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

// ── Cron validation ─────────────────────────────────────────────────
//
// Shared by POST (create) and PATCH (reschedule). Two checks:
//   1. Parseability via cron-parser (5-field standard, IST tz). Bullmq
//      uses the same parser, so anything that fails here would later
//      fail in upsertJobScheduler — better to reject up-front with a
//      structured 400 instead of a thrown 500.
//   2. Minimum-interval policy. Reads CONFIG.minCronIntervalMinutes
//      (env: MIN_CRON_INTERVAL_MINUTES, default 30): two runs in a row
//      must be at least that far apart, or users burn LLM quota by firing
//      far too often.

const DAY_SECONDS = 24 * 60 * 60;

/** Whether a cron's dates include two in a row. 28 years hold every mix of weekdays and leap days. */
function runsOnNeighbouringDays({ month, dayOfMonth, dayOfWeek }: ReturnType<typeof parseExpression>["fields"]): boolean {
  const months = new Set<number>(month);
  // cron-parser takes any date with an L as the last one, and a weekday L by its first digit.
  const dates = new Set((dayOfMonth as readonly (number | string)[]).map((d) => (typeof d === "string" ? "L" : d)));
  const weekdays = new Set((dayOfWeek as readonly (number | string)[]).map((d) => (typeof d === "string" ? `${Number(d[0]) % 7}L` : d)));
  const anyDate = dayOfMonth.length >= Math.max(...[...months].map((m) => new Date(Date.UTC(2004, m, 0)).getUTCDate()));
  // cron-parser reads only `*` (0 to 7) as any weekday; 0-6 lists each of them.
  const anyWeekday = dayOfWeek.length === 8;
  let ranBefore = false;
  for (let i = 0; i < 28 * 366; i++) {
    const day = new Date(Date.UTC(2001, 0, 1 + i));
    const inThisMonth = (daysLater: number) => new Date(Date.UTC(2001, 0, 1 + i + daysLater)).getUTCMonth() === day.getUTCMonth();
    const onDate = dates.has(day.getUTCDate()) || (dates.has("L") && !inThisMonth(1));
    const onWeekday = weekdays.has(day.getUTCDay()) || (weekdays.has(`${day.getUTCDay()}L`) && !inThisMonth(7));
    // As cron reads them: a date and a weekday both given means either.
    const runs = months.has(day.getUTCMonth() + 1) && (anyDate || anyWeekday ? onDate && onWeekday : onDate || onWeekday);
    if (runs && ranBefore) return true;
    ranBefore = runs;
  }
  return false;
}

/** Whether `cron` has two runs less than `minutes` apart. Throws when it isn't a cron. */
function firesCloserThan(cron: string, minutes: number): boolean {
  const parsed = parseExpression(cron, { tz: "Asia/Kolkata" });
  parsed.next();
  const { hour, minute, second } = parsed.fields;
  // Each value once: the parser keeps repeated ones.
  const [hours, minutesPast, seconds] = [hour, minute, second].map((field) => [...new Set<number>(field)]) as [number[], number[], number[]];
  const all = hours.flatMap((h) => minutesPast.flatMap((m) => seconds.map((s) => h * 3600 + m * 60 + s)));
  const times = [...new Set(all)].sort((a, b) => a - b);
  const min = minutes * 60;
  if (times.some((t, i) => i > 0 && t - times[i - 1]! < min)) return true;
  return times[0]! + DAY_SECONDS - times.at(-1)! < min && runsOnNeighbouringDays(parsed.fields);
}

function validateCronExpression(
  expr: string,
): { ok: true; cron: string } | { ok: false; error: string } {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: false, error: "cronExpression is required" };
  }
  const minInterval = CONFIG.minCronIntervalMinutes;
  let tooClose: boolean;
  try {
    tooClose = firesCloserThan(trimmed, minInterval);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid cronExpression: ${errMsg(err)}`,
    };
  }

  if (tooClose) {
    return {
      ok: false,
      error: `Minimum cron interval is ${minInterval} minutes, and this schedule has runs closer together than that.`,
    };
  }

  return { ok: true, cron: trimmed };
}

/** Schedules one person may have at a time: active, paused or waiting for approval. */
const MAX_JOBS_PER_PERSON = 100;

// ── Texts ───────────────────────────────────────────────────────────

type JobTextField = keyof typeof JOB_TEXTS;

/**
 * A job's task, context and label are stored texts (the data plane's schedule-* kinds); its
 * columns hold their markers. A browser sends each sealed (a box and its device signature); a
 * run's tool sends text the data plane takes as the agent's own word (reason agent-schedule).
 * `body`'s fields: undefined leaves a column alone, null or "" clears context and label, and the
 * task can't be empty. Returns the column values to write: the markers.
 */
async function storeJobTexts(
  req: Request,
  job: { id: string; orgId: string; userId: string },
  body: Partial<Record<JobTextField, unknown>>,
): Promise<{ task?: string; context?: string | null; label?: string | null }> {
  // A person's text is only ever that person's: a job of the agent's own run has no one to own it.
  if (job.userId === AGENT_RUN_USER) throw forbidden("A schedule belongs to the person who sets it up, so an agent's own run can't create or edit one");
  const out: { task?: string; context?: string | null; label?: string | null } = {};
  for (const field of Object.keys(JOB_TEXTS) as JobTextField[]) {
    const value = body[field];
    if (value === undefined) continue;
    const input = TextInput.safeParse(typeof value === "string" ? value.trim() : value ?? "");
    if (!input.success) throw badRequest(`${field} must be text or a sealed text`);
    if (input.data === "") {
      if (field === "task") throw badRequest("task cannot be empty");
      out[field] = null;
      continue;
    }
    const { source, base } = typeof input.data === "string" && principalOf(req)?.kind === "run"
      ? { source: { plain: input.data, reason: "agent-schedule" as const }, base: undefined }
      : textSource(req, input.data);
    out[field] = (await storeText({ orgId: job.orgId, userId: job.userId }, JOB_TEXTS[field], { orgId: job.orgId, jobId: job.id, userId: job.userId }, source, { base })).marker;
  }
  return out;
}

// ── Auth helpers ────────────────────────────────────────────────────

/**
 * The userId filter for list/read operations: always the requester (a running agent's tool: its
 * run's user); an admin of the session org may pass `?userId=<other>` (a user of that org). Jobs
 * may be keyed by EITHER id form (canonical Claw id, or the raw Spaces alias rows predating
 * canonicalization), so the filter matches every form of the target user, never a single id.
 */
async function resolveScopedUserIdFilter(
  req: Request,
  explicitUserId?: string,
): Promise<{ in: string[] }> {
  if (explicitUserId && !matchesAuthenticatedUserId(req, explicitUserId)) {
    // Agent admin of the session org, and only for a user of that org; never a running agent's tool.
    if (!req.session && (await job.userJobs(principalOf(req)!, explicitUserId))) {
      return { in: await userIdAliasesFor(explicitUserId) };
    }
    return { in: await ownAliases(req) }; // non-admin attempting cross-user read — clamp to self
  }
  return { in: await ownAliases(req) };
}

/**
 * The requester's own id forms. A running agent's tool's run token names one, so the rest are
 * looked up: older jobs may be keyed by the raw Spaces alias.
 */
async function ownAliases(req: Request): Promise<string[]> {
  return req.session ? userIdAliasesFor(getRequesterId(req)!) : getRequesterAliases(req);
}

/** A job as seen by anyone but its owner: same shape, texts withheld (only the owner can open them). */
function withoutJobText<T extends { task: string; context: string | null; label: string | null }>(row: T): Omit<T, "task"> & { task: string | null } {
  return { ...row, task: null, context: null, label: null };
}

// ── Helpers ──────────────────────────────────────────────────────────

function isSessionLockedError(error?: string | null): boolean {
  return error === "session_locked" || error?.includes("session_locked") === true;
}

function nextFireDate(row: { type: string; nextRunAt: Date | null; cronExpression: string | null; status: string }): Date | null {
  const next = nextFireText(row);
  return next ? new Date(next) : null;
}

function nextFireText(row: { type: string; nextRunAt: Date | null; cronExpression: string | null; status: string }): string | null {
  if (row.status !== "active") return null;
  if (row.nextRunAt) return row.nextRunAt.toISOString();
  if (row.type === "cron" && row.cronExpression) {
    try {
      return parseExpression(row.cronExpression, { tz: "Asia/Kolkata" }).next().toDate().toISOString();
    } catch {
      return null;
    }
  }
  return null;
}

async function postScheduledFailureNotice(row: {
  id: string;
  userId: string;
  agentSlug: string;
  orgId: string;
  channelId: string | null;
  conversationId: string | null;
  workspaceId: string | null;
  replyMode: string;
  targetChannelId: string | null;
  type: string;
  nextRunAt: Date | null;
  cronExpression: string | null;
  status: string;
  label: string | null;
}, error: string | null | undefined): Promise<void> {
  const agent = await prisma.agent.findFirst({
    where: { slug: row.agentSlug, orgId: row.orgId },
  });
  if (!agent) {
    log.error(`[scheduled-jobs/result] Agent ${row.agentSlug} not found for failure notice`);
    return;
  }

  let effectiveWorkspaceId = row.workspaceId;
  if (!effectiveWorkspaceId) {
    // No request here (job-owner row lookup at fire time): the unscoped
    // resolution relies on the user having a single active Spaces identity.
    effectiveWorkspaceId = await getWorkspaceIdForUser(row.userId, "scheduled-job").catch(() => null);
  }
  if (!effectiveWorkspaceId) {
    log.error(`[scheduled-jobs/result] Job ${row.id}: missing workspaceId for failure notice`);
    return;
  }

  const next = nextFireText(row);
  const message = [
    `Scheduled run failed: ${friendlyRunError(error)}`,
    ...(next ? [`Next run: ${next}.`] : []),
  ].join("\n");
  const bot: BotRef = { clawAgentId: agent.id, workspaceId: effectiveWorkspaceId };
  const botAuth = await getAgentBotAuth(agent.id, effectiveWorkspaceId);
  if (!botAuth) {
    log.error(`[scheduled-jobs/result] Agent ${row.agentSlug} is not added to workspace ${effectiveWorkspaceId}; failure notice not sent`);
    return;
  }
  const spacesAppUserId = botAuth.botUserId;

  if (row.replyMode === "channel" && (row.targetChannelId || row.channelId)) {
    await deliverToJobThread(
      {
        jobId: row.id,
        channelId: row.targetChannelId ?? row.channelId!,
        workspaceId: effectiveWorkspaceId,
        spacesAppUserId,
        bot,
      },
      { label: row.label, nextRunAt: nextFireDate(row) },
      { kind: "failure", error },
    );
    return;
  }

  if (row.channelId && row.conversationId) {
    await postAgentMessage(bot, { channelId: row.channelId, conversationId: row.conversationId, markdownText: message, metadata: { contentFormat: "markdown" } });
    return;
  }

  // row.userId is Claw-canonical; Spaces keys DMs by its workspace-scoped ids.
  const dmTarget = await spacesUserIdForClawUser(row.userId, effectiveWorkspaceId);
  const dmResult = (await spacesAppFetch("/channel/openDm", {
    targetUserId: dmTarget,
    workspaceId: effectiveWorkspaceId,
  }, bot)) as { channelId: string };
  await postAgentMessage(bot, { channelId: dmResult.channelId, markdownText: message, metadata: { contentFormat: "markdown" } });
}

type Flow = ReturnType<typeof buildScheduledJobApprovalFlow>;

/** Post a card about a job, as its agent's bot, in `thread`, else as a DM to the job's owner. */
async function postJobCard(
  row: { id: string; userId: string; agentSlug: string; orgId: string; workspaceId: string | null },
  thread: { channelId: string; conversationId: string } | null,
  build: (agent: { id: string; name: string }) => Flow | Promise<Flow>,
): Promise<void> {
  const agent = await prisma.agent.findFirst({ where: { slug: row.agentSlug, orgId: row.orgId } });
  if (!agent) {
    log.error(`[scheduled-jobs/approval] Agent ${row.agentSlug} not found — cannot post approval card for job ${row.id}`);
    throw new Error("Agent not found to post the approval card");
  }
  let workspaceId = row.workspaceId;
  if (!workspaceId) workspaceId = await getWorkspaceIdForUser(row.userId, "scheduled-job").catch(() => null);
  if (!workspaceId) {
    log.error(`[scheduled-jobs/approval] Job ${row.id}: missing workspaceId — cannot post approval card`);
    throw new Error("Missing workspaceId to post the approval card");
  }
  // The approval names the job's workspace, so the row has to as well.
  if (!row.workspaceId) await prisma.scheduledJob.update({ where: { id: row.id }, data: { workspaceId } });

  const bot: BotRef = { clawAgentId: agent.id, workspaceId };
  const botAuth = await getAgentBotAuth(agent.id, workspaceId);
  if (!botAuth) {
    log.error(`[scheduled-jobs/approval] Agent ${row.agentSlug} is not added to workspace ${workspaceId} — cannot post approval card for job ${row.id}`);
    throw new Error("Agent is not added to this Spaces workspace");
  }
  const spacesAppUserId = botAuth.botUserId;

  const card = sealCard(withSpacesAppId(await build(agent), agent.spacesAppId));

  if (thread) {
    await spacesBot("chat/postMessage", { body: { ...thread, flow: card, userId: spacesAppUserId, workspaceId } }, bot);
    return;
  }
  // row.userId is Claw-canonical; Spaces keys DMs by its workspace-scoped ids.
  const dmTarget = await spacesUserIdForClawUser(row.userId, workspaceId);
  const dmResult = (await spacesAppFetch("/channel/openDm", {
    targetUserId: dmTarget,
    workspaceId,
  }, bot)) as { channelId: string };
  await spacesBot("chat/postMessage", { body: {
    channelId: dmResult.channelId,
    flow: card,
    userId: spacesAppUserId,
    workspaceId,
  } }, bot);
}

/**
 * Post the approval card of a `pending_approval` job in the thread it was asked for in, else as a DM
 * to its owner. The job stays inert until the card is approved (routes/flow-action.ts
 * schedule-approval). A job of the agent's own run always has a thread: whoever sees it may approve.
 */
async function postScheduledJobApprovalCard(opts: {
  row: { id: string; userId: string; agentSlug: string; orgId: string; workspaceId: string | null; label: string | null; task: string; context: string | null };
  thread: { channelId: string; conversationId: string } | null;
  postsTo: string;
  scheduleSummary: string;
}): Promise<void> {
  const { row, thread, postsTo, scheduleSummary } = opts;
  await postJobCard(row, thread, async (agent) => {
    const flow = buildScheduledJobApprovalFlow({
      scheduledJobId: row.id,
      creatorUserId: row.userId,
      scheduleSummary,
      task: row.task,
      ...(row.context ? { context: row.context } : {}),
      postsTo,
      ...(row.label ? { label: row.label } : {}),
      agentId: agent.id,
      agentSlug: row.agentSlug,
      ...(isAgentRunUser(row.userId) && thread ? { conversationId: thread.conversationId } : {}),
    });
    return { ...flow, data: { ...flow.data, textHash: await jobTextHash(row) } };
  });
}

const MAX_ONCE_DELAY_MS = 89 * 24 * 60 * 60 * 1000;

/** Why a job's task and context can't change now, or null: a waiting job's card, and a running agent's job, were made for that exact text. */
function textLocked(req: Request, status: string, changesText: boolean): string | null {
  if (status === "pending_approval") return "This job is waiting for approval. Approve or decline it on its card first";
  if (changesText && principalOf(req)?.kind === "run") return "A person approved this job's exact task. Cancel it and schedule a new one instead";
  return null;
}

// ── POST / — create a scheduled job ─────────────────────────────────

// The job runs the agent as its owner and delivers where it was asked: an agent the owner may call
// (a run: its own agent), and a channel, conversation and workspace that are the owner's to post in.
router.post("/", guard({
  who: ["user", "run"],
  body: { agentSlug: job.agent, channelId: channel, conversationId: conversation, workspaceId: workspace },
  required: ["agentSlug"],
}), asyncHandler(async (req: Request, res: Response) => {
  const {
    agentSlug,
    type, delayMs, cronExpression,
    label, maxRuns, replyMode,
    workspaceId: bodyWorkspaceId,
    id: bodyJobId,
  } = req.body as {
    agentSlug?: string;
    /** The row id texts/intake gave the browser to seal for (required with a sealed text). */
    id?: unknown;
    channelId?: string;
    conversationId?: string;
    type?: string;
    delayMs?: number;
    cronExpression?: string;
    label?: unknown;
    maxRuns?: number;
    replyMode?: string;
    workspaceId?: string;
  };

  let { channelId, conversationId } = req.body as { channelId?: string; conversationId?: string };
  const { task, context } = req.body as { task?: unknown; context?: unknown };
  // Trimmed as they are stored: the owner's approval covers their exact text.
  const words = (value: unknown): string | undefined => (typeof value === "string" && value.trim()) || undefined;

  // Spaces' app API requires workspaceId on postMessage / openDm. Capture
  // it now so the result handler can pass it through later. Priority:
  //   1. Body (a runtime tool may pass it explicitly)
  //   2. `xyne_last_workspace` cookie (browser flow)
  //   3. Spaces DB live read (works even when neither of the above is set —
  //      common for non-browser triggers or when the cookie can't cross
  //      the claw / spaces domain boundary)
  // The cookie is the client's own word, so it counts only for a workspace the owner is in.
  const p = principalOf(req)!;
  let workspaceId: string | undefined = bodyWorkspaceId?.trim() || (p.kind === "run" ? p.workspaceId : undefined);
  const cookieWorkspaceId = workspaceId ? undefined : readWorkspaceCookie(req);
  if (cookieWorkspaceId && (await workspace(p, cookieWorkspaceId, req))) workspaceId = cookieWorkspaceId;

  // The owner is always the requester (a running agent's tool: its run's user,
  // for its own agent) — a job runs as its owner, so no one creates one for
  // another person.
  const requesterId = getRequesterId(req);

  if (!requesterId || !agentSlug || !task || !type) {
    throw badRequest("agentSlug, task, and type are required");
  }

  // Canonicalize: the stored row and every downstream owner lookup must carry
  // Claw's canonical id — a session may carry the raw Spaces workspace alias
  // (fail-open to the supplied id when unresolvable).
  const ownerUserId = await resolveCanonicalUserIdOrSelf(requesterId, requestWorkspaceHint(req));

  // The job's org is its owner's (the principal's): a person with no org schedules nothing.
  const requestOrgId = isPerson(p) ? p.orgId : undefined;
  if (!requestOrgId) {
    log.error(`[scheduled-jobs/create] orgId is required userId=${ownerUserId} requesterId=${requesterId} agentSlug=${agentSlug} channelId=${channelId ?? "none"} conversationId=${conversationId ?? "none"} workspaceId=${workspaceId ?? "none"} type=${type}`);
    throw badRequest("orgId is required");
  }
  const agent = await prisma.agent.findFirst({
    where: { slug: agentSlug, orgId: requestOrgId },
    select: { orgId: true },
  });
  if (!agent) {
    log.warn(`[scheduled-jobs/create] agent org-scoped miss slug=${agentSlug} orgId=${requestOrgId ?? "none"} userId=${ownerUserId}`);
    throw notFound("Agent not found");
  }

  // Fallback: a browser request carrying the user's own Claw session token — the
  // workspace requireAuth verified for it (x-spaces-workspace-id). Most
  // browser callers don't send workspaceId in the body, and the
  // `xyne_last_workspace` cookie can be absent. Without a workspace the row
  // gets workspaceId=NULL and Spaces rejects result delivery when it fires.
  if (!workspaceId && clawSessionToken(req)) {
    const verifiedWorkspaceId = requestWorkspaceHint(req);
    if (verifiedWorkspaceId) {
      workspaceId = verifiedWorkspaceId;
      log.info(`[scheduled-jobs] resolved workspaceId=${workspaceId} from the verified browser request for userId=${ownerUserId}`);
    }
  }

  // Final fallback: read workspaceId straight off the user row (no live
  // session required). Reminders typed hours earlier / runtime tool calls / automation
  // triggers previously fell through to a NULL workspaceId — and Spaces then
  // silently rejected result delivery when the job fired ("missing
  // workspaceId on row"). The user row always carries the workspaceId.
  if (!workspaceId) {
    const wsId = await getWorkspaceIdForUser(ownerUserId, "scheduled-job", requestWorkspaceHint(req));
    if (wsId) {
      workspaceId = wsId;
      log.info(`[scheduled-jobs] resolved workspaceId=${workspaceId} from users row for userId=${ownerUserId}`);
    } else {
      log.warn(`[scheduled-jobs] no workspaceId from body/cookie/request/usersRow for userId=${ownerUserId} — row will be created with NULL and result delivery will fail`);
    }
  }

  // An agent's own run (an automation) has a conversation of its own: its job belongs in the Spaces
  // thread the automation is about, where someone can approve it.
  if (p.kind === "run" && isAgentRunUser(ownerUserId)) {
    const ctx = await resolveSessionContext(p.sessionId);
    if (!ctx?.channelId || !ctx.conversationId) {
      throw badRequest("This run has no Spaces thread where someone could approve a schedule. Ask a person to set it up.");
    }
    ({ channelId, conversationId } = ctx);
    workspaceId ??= ctx.workspaceId;
  }

  if (type !== "once" && type !== "cron") {
    throw badRequest("type must be 'once' or 'cron'");
  }

  if (type === "once" && (delayMs == null || delayMs <= 0)) {
    throw badRequest("delayMs is required and must be > 0 for type='once'");
  }
  // Its owner's approval ends by then (browser/device.ts DELEGATION_SECONDS).
  if (type === "once" && delayMs! > MAX_ONCE_DELAY_MS) {
    throw badRequest("A one-time job can be at most 89 days away");
  }

  if (type === "cron" && !cronExpression) {
    throw badRequest("cronExpression is required for type='cron'");
  }

  // Validate parseability + min-interval policy. Shared with PATCH.
  let normalizedCron: string | undefined;
  if (type === "cron" && cronExpression) {
    const v = validateCronExpression(cronExpression);
    if (!v.ok) {
      throw badRequest(v.error);
    }
    normalizedCron = v.cron;
  }

  // An agent's own run has no person to count for.
  if (!isAgentRunUser(ownerUserId)) {
    const held = await prisma.scheduledJob.count({ where: { userId: ownerUserId, status: { in: ["active", "paused", "pending_approval"] } } });
    if (held >= MAX_JOBS_PER_PERSON) {
      throw conflict(`You already have ${held} schedules. Cancel one you no longer need, then try again.`);
    }
  }

  const nextRunAt = type === "once" ? new Date(Date.now() + delayMs!) : null;

  // A channel-targeted result (`replyMode === "channel"`) is a broadcast into a
  // shared channel. It must never be armed silently — gate it behind an explicit
  // approval card. When there is no channel to post into, there is nothing to
  // broadcast, so the normal (thread/DM) path applies.
  const isChannelBroadcast = (replyMode === "channel") && !!channelId;
  // A job an agent sets up waits for a person too.
  const needsApproval = isChannelBroadcast || p.kind === "run";

  // The texts go to the data plane first, under the row's id (it takes a text for a row not yet made).
  const sealed = [task, context, label].some((v) => typeof v === "object" && v !== null);
  const givenId = typeof bodyJobId === "string" && ROW_ID.test(bodyJobId) ? bodyJobId : undefined;
  if (sealed && !givenId) throw badRequest("id (the intake's rowId) is required with a sealed text");
  const jobId = givenId ?? newRowId();
  const cardTask = words(task);
  if (needsApproval && !cardTask) throw badRequest("This job needs approval on a card, which can't show a sealed task");
  // A job of the agent's own run has no person to own its texts yet: only its card holds them, until
  // whoever approves it takes them over (routes/flow-action.ts).
  const texts: Awaited<ReturnType<typeof storeJobTexts>> = isAgentRunUser(ownerUserId)
    ? { task: "" }
    : await storeJobTexts(req, { id: jobId, orgId: agent.orgId, userId: ownerUserId }, { task, context, label });

  // Create Prisma row
  const row = await prisma.scheduledJob.create({
    data: {
      id: jobId,
      userId: ownerUserId,
      agentSlug,
      task: texts.task!,
      context: texts.context ?? null,
      channelId: channelId ?? null,
      conversationId: conversationId ?? null,
      type,
      delayMs: type === "once" ? BigInt(delayMs!) : null,
      cronExpression: type === "cron" ? (normalizedCron ?? null) : null,
      maxRuns: maxRuns ?? (type === "once" ? 1 : null),
      nextRunAt,
      label: texts.label ?? null,
      workspaceId: workspaceId ?? null,
      replyMode: replyMode ?? "thread",
      // Armed only after the card posted below is approved; until then it sits inert
      // (the worker skips non-active rows).
      ...(needsApproval ? { status: "pending_approval" } : {}),
      orgId: agent.orgId,
    },
  });

  const data: ScheduledJobData = {
    scheduledJobId: row.id,
    userId: ownerUserId,
    agentSlug,
    channelId: channelId ?? undefined,
    conversationId: conversationId ?? undefined,
  };

  // Not enqueued: approving the card arms it (routes/flow-action.ts).
  if (needsApproval) {
    const thread = channelId && conversationId ? { channelId, conversationId } : null;
    try {
      await postScheduledJobApprovalCard({
        // The words as sent: the row holds their markers.
        row: { ...row, task: cardTask!, context: words(context) ?? null, label: words(label) ?? null },
        thread,
        postsTo: isChannelBroadcast
          ? `a new message in <channelid:${channelId}>, visible to everyone in that channel`
          : thread ? "a reply in this thread" : "a direct message to you",
        scheduleSummary: nextRunAt
          ? `Once, ${ist(nextRunAt)}, or right away if approved after that`
          : `Recurring, \`${normalizedCron}\` (IST)${row.maxRuns ? `, ${row.maxRuns} times at most` : ""}`,
      });
    } catch (err) {
      log.error(`[scheduled-jobs] approval card for job ${row.id} not posted: ${errMsg(err)}`);
      await prisma.scheduledJob.update({ where: { id: row.id }, data: { status: "cancelled" } });
      throw new HttpError(502, "Couldn't post the approval card, so nothing was scheduled");
    }
    log.info(`[scheduled-jobs] Created ${type} job ${row.id} for agent ${agentSlug} as pending_approval`);
    ok(res, {
      id: row.id,
      type: row.type,
      status: "pending_approval",
      requiresApproval: true,
      nextRunAt: nextRunAt?.toISOString(),
      cronExpression: row.cronExpression,
      label: row.label,
    });
    return;
  }

  // Enqueue in BullMQ
  if (type === "once") {
    const bullJobId = await enqueueDelayedJob(data, delayMs!);
    await prisma.scheduledJob.update({
      where: { id: row.id },
      data: { bullJobId },
    });
  } else {
    const schedulerId = `cron-${row.id}`;
    await enqueueCronJob(schedulerId, data, normalizedCron!);
    await prisma.scheduledJob.update({
      where: { id: row.id },
      data: { bullSchedulerId: schedulerId },
    });
  }

  log.info(`[scheduled-jobs] Created ${type} job ${row.id} for agent ${agentSlug}`);

  ok(res, {
    id: row.id,
    type: row.type,
    status: row.status,
    nextRunAt: nextRunAt?.toISOString(),
    cronExpression: row.cronExpression,
    label: row.label,
  });
}));

// ── GET / — list jobs ───────────────────────────────────────────────

/**
 * The jobs a list may show (null: none), of one agent when `agentSlug` names it.
 *
 * READ-ONLY visibility over every schedule configured on an agent: a ScheduledJob is keyed by its
 * CREATING user, and resolveScopedUserIdFilter clamps a list to the requester. That is right for
 * "my schedules", but an agent editor opening the agent's Schedules tab would see an empty list,
 * though the tab is rendered for anyone with canEdit (frontend agentPermissions). So one agent's
 * full set is shown to its owner, an EDITOR/CONTRIBUTOR share or an agent admin of the session org
 * (acl/policies/scheduled-job.ts agentJobs); a running agent's tool sees its own user's jobs only.
 * Mutations (pause/resume/patch/delete) are the job's owner's or an agent admin's (job.control): a
 * scheduled run executes under its creator's identity and credentials.
 *
 * A run lists its own org's jobs, and an agent's own run only its agent's: none with no org or for
 * another agent.
 */
async function jobFilter(req: Request, agentSlug: string | undefined, qUserId: string | undefined): Promise<Record<string, unknown> | null> {
  const p = principalOf(req);
  const requesterId = getRequesterId(req);
  const where: Record<string, unknown> = agentSlug ? { agentSlug } : {};
  const agentScoped = !!agentSlug && !!requesterId && !req.session && (await job.agentJobs(p!, agentSlug));
  if (!agentScoped) where["userId"] = await resolveScopedUserIdFilter(req, qUserId);
  // Session callers see their session org's jobs only.
  const sessionOrgId = getOrgId(req);
  if (requesterId && sessionOrgId) where["orgId"] = sessionOrgId;
  if (p?.kind !== "run") return where;
  if (!p.orgId) return null;
  where["orgId"] = p.orgId;
  if (p.userId !== AGENT_RUN_USER) return where;
  if (!p.agentSlug || (agentSlug && agentSlug !== p.agentSlug)) return null;
  where["agentSlug"] = p.agentSlug;
  return where;
}

router.get("/", guard({ who: ["user", "run"] }), asyncHandler(async (req: Request, res: Response) => {
  const { userId: qUserId, status, agentSlug } = req.query as { userId?: string; status?: string; agentSlug?: string };
  const where = await jobFilter(req, agentSlug, qUserId);
  if (!where) {
    ok(res, []);
    return;
  }
  if (status) where["status"] = status;

  const rows = await prisma.scheduledJob.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  const textOwners = await ownAliases(req);
  ok(res, rows.map((r) => {
    const row = { ...r, delayMs: r.delayMs != null ? Number(r.delayMs) : null };
    return textOwners.includes(r.userId) ? row : withoutJobText(row);
  }));
}));

// ── GET /runs — list runs across jobs (filter by agentSlug) ─────────

router.get("/runs", guard({ who: ["user", "run"] }), asyncHandler(async (req: Request, res: Response) => {
  const { agentSlug, userId: qUserId } = req.query as { agentSlug?: string; userId?: string };
  if (!agentSlug) {
    throw badRequest("agentSlug is required");
  }

  const jobWhere = await jobFilter(req, agentSlug, qUserId);
  if (!jobWhere) {
    ok(res, []);
    return;
  }

  const jobIds = await prisma.scheduledJob.findMany({
    where: jobWhere,
    select: { id: true },
  });

  const runs = await prisma.scheduledJobRun.findMany({
    where: { scheduledJobId: { in: jobIds.map((j) => j.id) } },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      scheduledJob: {
        select: { label: true, task: true, cronExpression: true, userId: true },
      },
    },
  });

  // A job's runs are its owner's: others see status and timing, the error as its class, no result.
  const textOwners = await ownAliases(req);
  ok(res, (await agentRunRepository.withOpenScope(runs)).map(({ scheduledJob: { userId: jobUserId, ...jobFields }, ...run }) =>
    textOwners.includes(jobUserId)
      ? { ...run, scheduledJob: jobFields }
      : {
          ...run,
          result: null,
          scheduledJob: { ...jobFields, task: null, label: null },
        }));
}));

// ── GET /:id — get single job ───────────────────────────────────────

// Own job (either id form), an agent admin of the job's org, or a maintainer of the agent the job
// belongs to (acl/policies/scheduled-job.ts view); only the owner sees its text.
router.get("/:id", guard({ who: ["user", "run"], params: { id: job.view } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const row = await prisma.scheduledJob.findUnique({ where: { id: req.params.id } });
  if (!row) {
    throw notFound("Not found");
  }
  const shaped = { ...row, delayMs: row.delayMs != null ? Number(row.delayMs) : null };
  ok(res, matchesAuthenticatedUserId(req, row.userId) ? shaped : withoutJobText(shaped));
}));

// ── PATCH /:id — update editable fields on a job ────────────────────
//
// Only the owner can change display/delivery options AND, for active cron
// jobs, the cron expression itself. Rescheduling a cron job re-binds the
// BullMQ scheduler in Redis to the new pattern (still tz="Asia/Kolkata"
// per scheduled-jobs-queue.ts). delayMs / agentSlug / type remain
// non-editable — those should go through delete + recreate.

// The owner only, in person: the job runs as its owner, so no admin may edit its content, and a
// running agent uses the POST actions below. A new delivery channel must be one the owner may post in.
router.patch("/:id", guard({ who: ["user"], params: { id: job.own }, body: { targetChannelId: channel } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const row = await prisma.scheduledJob.findUnique({ where: { id: req.params.id } });
  if (!row) {
    throw notFound("Not found");
  }

  const { replyMode, label, targetChannelId, cronExpression, nextRunAt, task, context } = req.body as {
    replyMode?: string;
    label?: unknown;
    targetChannelId?: string | null;
    cronExpression?: string;
    nextRunAt?: string;
    task?: unknown;
    context?: unknown;
  };
  const locked = textLocked(req, row.status, task !== undefined || context !== undefined);
  if (locked) throw badRequest(locked);

  const data: {
    replyMode?: string;
    label?: string | null;
    targetChannelId?: string | null;
    cronExpression?: string;
    delayMs?: bigint;
    nextRunAt?: Date;
    task?: string;
    context?: string | null;
  } = {};
  if (replyMode !== undefined) {
    if (replyMode !== "thread" && replyMode !== "channel") {
      throw badRequest("replyMode must be 'thread' or 'channel'");
    }
    data.replyMode = replyMode;
  }
  if (targetChannelId !== undefined) {
    // Empty string / null clears the override (revert to originating channel).
    const trimmed = targetChannelId == null ? null : String(targetChannelId).trim();
    data.targetChannelId = trimmed && trimmed.length > 0 ? trimmed : null;
  }

  let cronChanged = false;
  if (cronExpression !== undefined) {
    if (row.type !== "cron") {
      throw badRequest("cronExpression can only be changed on type='cron' jobs");
    }
    if (row.status !== "active") {
      throw badRequest("Only active jobs can be rescheduled");
    }
    // Same parseability + min-interval policy as POST. validateCronExpression
    // returns the trimmed value on success.
    const v = validateCronExpression(String(cronExpression));
    if (!v.ok) {
      throw badRequest(v.error);
    }
    // Also when it is the saved one: saving again starts a schedule that could not be started.
    data.cronExpression = v.cron;
    cronChanged = true;
  }

  let onceRescheduled = false;
  if (nextRunAt !== undefined) {
    if (row.type !== "once") {
      throw badRequest("nextRunAt can only be changed on type='once' jobs");
    }
    if (row.status !== "active") {
      throw badRequest("Only active jobs can be rescheduled");
    }
    const newDate = new Date(String(nextRunAt));
    if (isNaN(newDate.getTime())) {
      throw badRequest("nextRunAt must be a valid ISO datetime (e.g. '2026-05-26T19:30:00Z')");
    }
    const newDelayMs = newDate.getTime() - Date.now();
    // 5s floor so a clock-skew race between client/server doesn't push
    // the new schedule into the past on submit.
    if (newDelayMs < MIN_ONCE_DELAY_MS) {
      throw badRequest("nextRunAt must be at least 5 seconds in the future");
    }
    data.nextRunAt = newDate;
    data.delayMs = BigInt(newDelayMs);
    onceRescheduled = true;
  }

  // Last, so a refused field leaves every text as it was. task is the agent instruction executed on
  // every fire (NOT NULL column); the worker reads it live from the row, so an edit takes effect on
  // the next run with no Redis re-bind. An empty task is refused so a job can't be silently turned
  // into a no-op; an empty context or label clears it.
  Object.assign(data, await storeJobTexts(req, row, { task, context, label }));

  if (Object.keys(data).length === 0) {
    throw badRequest("No editable fields supplied");
  }

  const updated = await prisma.scheduledJob.update({ where: { id: row.id }, data });

  if (cronChanged || onceRescheduled) {
    try {
      await queueAtSavedTime(updated);
      log.info(`[scheduled-jobs] Rescheduled ${updated.id} → ${timeOf(updated)}`);
    } catch (err) {
      // The row is already updated: say so, as the queue may still have the old time.
      log.error(`[scheduled-jobs] Failed to queue ${updated.id} at its new time:`, err);
      throw new HttpError(500, cronChanged
        ? "The new schedule is saved, but could not be started. Pause and resume the job to start it."
        : "The new time is saved, but could not be started. Save it again.");
    }
  }

  ok(res, { ...updated, delayMs: updated.delayMs != null ? Number(updated.delayMs) : null });
}));

// ── DELETE /:id — cancel a job ──────────────────────────────────────

// ── POST /:id/pause — pause an active job (unbind from BullMQ, keep row) ──

router.post(
  "/:id/pause",
  guard({ who: ["user", "run"], params: { id: job.control } }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const row = await prisma.scheduledJob.findUnique({
      where: { id: req.params.id },
    });
    if (!row) {
      throw notFound("Not found");
    }

    const auth = await assertCanControlScheduledJob(req, row);
    if (auth.ok === false) {
      throw new HttpError(auth.status, auth.error);
    }

    if (row.status === "paused") {
      ok(res, { id: row.id, status: row.status });
      return;
    }
    if (row.status !== "active") {
      throw badRequest(`Only active jobs can be paused (current status: ${row.status})`);
    }

    if (row.type === "once" && row.bullJobId) {
      await cancelJob(row.bullJobId).catch((err) => {
        log.warn(
          `[scheduled-jobs] Failed to remove delayed job ${row.bullJobId} while pausing ${row.id}:`,
          err instanceof Error ? err.message : err,
        );
      });
    }
    if (row.type === "cron" && row.bullSchedulerId) {
      await cancelCronJob(row.bullSchedulerId).catch((err) => {
        log.warn(
          `[scheduled-jobs] Failed to remove scheduler ${row.bullSchedulerId} while pausing ${row.id}:`,
          err instanceof Error ? err.message : err,
        );
      });
    }

    const updated = await prisma.scheduledJob.update({
      where: { id: row.id },
      data: { status: "paused" },
    });

    log.info(`[scheduled-jobs] Paused job ${row.id} by ${auth.actorUserId}`);
    ok(res, { id: updated.id, status: updated.status });
  }),
);

// ── POST /:id/resume — resume a paused job (re-bind to BullMQ) ────────────
// By the owner in person: a running agent can pause a job, not start it again.

router.post(
  "/:id/resume",
  guard({ who: ["user", "run"], params: { id: job.own } }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    if (principalOf(req)?.kind === "run") {
      throw new HttpError(403, "Only the job's owner can resume it, in the agent's schedules in Spaces");
    }
    const row = await prisma.scheduledJob.findUnique({
      where: { id: req.params.id },
    });
    if (!row) {
      throw notFound("Not found");
    }

    // Owner only: a resumed job runs as its owner, so an agent admin resuming it would act as them.
    const auth = await assertCanControlScheduledJob(req, row, { ownerOnly: true });
    if (auth.ok === false) {
      throw new HttpError(auth.status, auth.error);
    }

    if (row.status === "active") {
      ok(res, { id: row.id, status: row.status });
      return;
    }
    if (row.status !== "paused") {
      throw badRequest(`Only paused jobs can be resumed (current status: ${row.status})`);
    }

    const jobData: ScheduledJobData = {
      scheduledJobId: row.id,
      userId: row.userId,
      agentSlug: row.agentSlug,
      ...(row.channelId ? { channelId: row.channelId } : {}),
      ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    };
    let updateData: {
      status: string;
      bullJobId?: string;
      bullSchedulerId?: string;
      nextRunAt?: Date;
      delayMs?: bigint;
    } = { status: "active" };

    if (row.type === "cron") {
      if (!row.cronExpression) {
        throw badRequest("Cannot resume cron job without cronExpression");
      }
      const schedulerId = row.bullSchedulerId ?? `cron-${row.id}`;
      await enqueueCronJob(schedulerId, jobData, row.cronExpression);
      updateData = { ...updateData, bullSchedulerId: schedulerId };
    } else if (row.type === "once") {
      const targetRunAt =
        row.nextRunAt && row.nextRunAt.getTime() > Date.now() + 5_000
          ? row.nextRunAt
          : new Date(Date.now() + 5_000);
      const delayMs = targetRunAt.getTime() - Date.now();
      const bullJobId = await enqueueDelayedJob(jobData, delayMs);
      updateData = {
        ...updateData,
        bullJobId,
        nextRunAt: targetRunAt,
        delayMs: BigInt(delayMs),
      };
    } else {
      throw badRequest(`Unknown scheduled job type: ${row.type}`);
    }

    const updated = await prisma.scheduledJob.update({
      where: { id: row.id },
      data: updateData,
    });

    log.info(`[scheduled-jobs] Resumed job ${row.id} by ${auth.actorUserId}`);
    ok(res, {
      id: updated.id,
      status: updated.status,
      nextRunAt: updated.nextRunAt?.toISOString(),
    });
  }),
);

// ── POST /:id/cancel — tool-friendly cancel (mirrors DELETE, keeps row) ───

router.post(
  "/:id/cancel",
  guard({ who: ["user", "run"], params: { id: job.control } }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const row = await prisma.scheduledJob.findUnique({
      where: { id: req.params.id },
    });
    if (!row) {
      throw notFound("Not found");
    }

    const auth = await assertCanControlScheduledJob(req, row);
    if (auth.ok === false) {
      throw new HttpError(auth.status, auth.error);
    }

    if (row.status === "cancelled") {
      ok(res, { id: row.id, status: row.status });
      return;
    }
    if (row.status === "completed") {
      throw badRequest("Completed jobs cannot be cancelled");
    }

    if (row.type === "once" && row.bullJobId) {
      await cancelJob(row.bullJobId).catch(() => {});
    }
    if (row.type === "cron" && row.bullSchedulerId) {
      await cancelCronJob(row.bullSchedulerId).catch(() => {});
    }

    const updated = await prisma.scheduledJob.update({
      where: { id: row.id },
      data: { status: "cancelled" },
    });

    log.info(
      `[scheduled-jobs] Cancelled job ${row.id} by ${auth.actorUserId}`,
    );
    ok(res, { id: updated.id, status: updated.status });
  }),
);

// ── POST /:id/update — edit the prompt/task (and label) of a job ──────
//
// Companion to PATCH /:id for the agent path: the scheduled-job-control tool
// calls it with its run's token (its user and agent). Reuse
// assertCanControlScheduledJob so an agent can only edit its OWN job (owner +
// agent clamp, plus the currentScheduledJobId clamp when it runs inside one).
// Because the worker reads task/context live from the row, no Redis re-bind is
// needed — this is a pure DB write that the next fire picks up. Owner only on
// the browser path: the job runs as its owner, so no admin edits its content.
router.post(
  "/:id/update",
  guard({ who: ["user", "run"], params: { id: job.own } }),
  asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
    const row = await prisma.scheduledJob.findUnique({
      where: { id: req.params.id },
    });
    if (!row) {
      throw notFound("Not found");
    }

    const auth = await assertCanControlScheduledJob(req, row, { ownerOnly: true });
    if (auth.ok === false) {
      throw new HttpError(auth.status, auth.error);
    }

    const { task, context, label } = req.body as { task?: unknown; context?: unknown; label?: unknown };
    const locked = textLocked(req, row.status, task !== undefined || context !== undefined);
    if (locked) throw badRequest(locked);
    const data = await storeJobTexts(req, row, { task, context, label });

    if (Object.keys(data).length === 0) {
      throw badRequest("No editable fields supplied (task, context, label)");
    }

    const updated = await prisma.scheduledJob.update({
      where: { id: row.id },
      data,
    });

    log.info(
      `[scheduled-jobs] Updated task/context on job ${row.id} by ${auth.actorUserId}`,
    );
    ok(res, { id: updated.id, status: updated.status });
  }),
);

// ── POST /:id/reschedule — a running agent asks for another time ──────
//
// Changes nothing: posts a card with the old and the new time, and the job moves when its owner
// approves there (routes/flow-action.ts "job-reschedule"). A person changes the time with PATCH.
router.post("/:id/reschedule", guard({ who: ["run"], params: { id: job.own } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const row = await prisma.scheduledJob.findUnique({ where: { id: req.params.id } });
  if (!row) throw notFound("Not found");
  const auth = await assertCanControlScheduledJob(req, row, { ownerOnly: true });
  if (auth.ok === false) throw new HttpError(auth.status, auth.error);
  if (row.status === "pending_approval") throw badRequest("This job is waiting for approval. Its card has to be approved or declined first");
  if (row.status !== "active" && row.status !== "paused") throw badRequest(`Only active or paused jobs can be moved (current status: ${row.status})`);

  const to = newTime(row.type, req.body as { cronExpression?: unknown; runAt?: unknown });
  const from = timeOf(row);
  const [fromWords, toWords] = [timeInWords(row.type, from), timeInWords(row.type, to)];
  // As the card would show them.
  if (toWords === fromWords) throw badRequest("The job already runs at that time, to the minute");

  // In the Spaces thread the agent was asked in, in the job's workspace (its bot posts the card). A twin
  // speaks for its person there, so its card goes to them alone, as does one asked for anywhere else.
  const p = principalOf(req);
  const run = p?.kind === "run"
    ? await prisma.agentRun.findUnique({ where: { sessionId: p.sessionId }, select: { triggerSource: true, workspaceId: true, channelId: true, conversationId: true } })
    : null;
  const thread = run?.triggerSource === "spaces" && run.workspaceId === row.workspaceId && row.agentSlug !== "digital-twin" && run.channelId && run.conversationId
    ? { channelId: run.channelId, conversationId: run.conversationId }
    : null;
  try {
    await postJobCard(row, thread, (agent) => buildJobRescheduleFlow({
      scheduledJobId: row.id,
      creatorUserId: row.userId,
      agentSlug: row.agentSlug,
      agentName: agent.name,
      from,
      to,
      fromWords,
      toWords,
      paused: row.status === "paused",
    }));
  } catch (err) {
    log.error(`[scheduled-jobs] reschedule card for job ${row.id} not posted: ${errMsg(err)}`);
    throw new HttpError(502, "Couldn't post the approval card, so the job keeps its time");
  }
  log.info(`[scheduled-jobs] Asked to move job ${row.id}`);
  ok(res, { id: row.id, status: row.status, requiresApproval: true, card: thread ? "thread" : "dm" });
}));

/** The time a job of `type` is asked to move to, checked as for a new job. */
function newTime(type: string, { cronExpression, runAt }: { cronExpression?: unknown; runAt?: unknown }): string {
  if (type === "cron") {
    if (typeof cronExpression !== "string") throw badRequest("This is a recurring job: pass cronExpression");
    const v = validateCronExpression(cronExpression);
    if (!v.ok) throw badRequest(v.error);
    return v.cron;
  }
  // With its offset, so it can't be read in another time zone than the one meant.
  const at = typeof runAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i.test(runAt) ? new Date(runAt) : null;
  if (!at || isNaN(at.getTime())) throw badRequest("This is a one-time job: pass runAt, a date and time with its offset (e.g. '2026-05-26T19:30:00+05:30')");
  const delay = at.getTime() - Date.now();
  if (delay < MIN_ONCE_DELAY_MS) throw badRequest("runAt must be at least 5 seconds in the future");
  if (delay > MAX_ONCE_DELAY_MS) throw badRequest("A one-time job can be at most 89 days away");
  return at.toISOString();
}

// Delete is restricted to the job owner or an agent admin of the job's org — never a running
// agent's tool acting beyond its own user's jobs.
router.delete("/:id", guard({ who: ["user", "run"], params: { id: job.control } }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const row = await prisma.scheduledJob.findUnique({ where: { id: req.params.id } });
  if (!row) {
    throw notFound("Not found");
  }

  // Remove from BullMQ
  if (row.type === "once" && row.bullJobId) {
    await cancelJob(row.bullJobId).catch(() => {});
  }
  if (row.type === "cron" && row.bullSchedulerId) {
    await cancelCronJob(row.bullSchedulerId).catch(() => {});
  }

  await prisma.scheduledJob.update({
    where: { id: row.id },
    data: { status: "cancelled" },
  });

  log.info(`[scheduled-jobs] Cancelled job ${row.id}`);
  ok(res);
}));

// ── POST /:id/result — callback from xyne-claw after scheduled run ──

// Runtime-only (service assertion): this is the run-result callback from xyne-claw. The router is
// mounted under requireAuth (which accepts a browser session) for job
// management, so without this an ordinary logged-in user could POST a forged
// result that posts a message as the agent into the job owner's channel.
// The job is checked against the run in handleScheduledJobResult, before the ack.
router.post("/:id/result", requireRuntime, requireResultToken((req) => req.body?.sessionId), guard({ who: ["run"] }), revealAnswerKeepFiles, async (req: Request<{ id: string }>, res: Response) => {
  const out = await handleScheduledJobResult(resultRun(res), req.params.id, req.body as ScheduledJobResultPayload, res.locals["delivered"] as ScheduledJobResultPayload);
  res.status(out.status).json(out.body);
  await out.after?.();
});

/** A scheduled job run's result, as /:id/result takes it. */
export interface ScheduledJobResultPayload {
  sessionId?: string;
  userId?: string;
  status?: string;
  result?: string;
  error?: string;
  toolsUsed?: string[];
  toolInvocations?: unknown;
  tokenUsage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  attachments?: RunAttachment[];
  /** Writes the run queued for approval. */
  pendingActions?: unknown;
  provider?: string;
  model?: string;
  lastTurn?: number;
}

/**
 * Whether session `sid` is a run the scheduler started for job `id`, or a retry of one: its
 * AgentRun names the job (a retry's row copies its root's).
 */
async function isJobRun(id: string, sid: string): Promise<boolean> {
  return !!(await prisma.agentRun.findFirst({ where: { scheduledJobId: id, sessionId: sid }, select: { id: true } }));
}

/**
 * A scheduled job run's result (/:id/result), for the run `run` names: refused unless the run is
 * one the scheduler started for this job, by the job's owner, else acked, then the result
 * finalized and delivered. `stored` is the result as claw-auth stores it, `payload` as it
 * delivers it (lib/reveal-answer.ts).
 */
export async function handleScheduledJobResult(run: Pick<SessionTokenPayload, "sid" | "uid">, id: string, stored: ScheduledJobResultPayload, payload: ScheduledJobResultPayload): Promise<CallbackOutcome> {
  await closeRunOfFormerMember(run.sid);
  // Only this job's own run, by its token's session and user: no result lands in another job.
  // Checked before the ack: a database or Redis error is a 503, which claw retries.
  let job: { userId: string } | null;
  let jobRun: boolean;
  let delivered: boolean;
  try {
    job = await prisma.scheduledJob.findUnique({ where: { id }, select: { userId: true } });
    jobRun = !!job && (await isJobRun(id, run.sid));
    // Once per run: a result already delivered for this session (its job run completed) is acked.
    delivered = jobRun && !!(await prisma.scheduledJobRun.findFirst({
      where: { scheduledJobId: id, sessionId: run.sid, completedAt: { not: null } },
      select: { id: true },
    }));
  } catch (err) {
    log.error(`[scheduled-jobs/result] Job ${id}: could not check session ${run.sid}: ${errMsg(err)}`);
    return { status: 503, body: { success: false, error: "try again" } };
  }
  if (!job || !jobRun || !(await userIdAliasesFor(job.userId)).includes(run.uid)) {
    log.warn(`[scheduled-jobs/result] session ${run.sid} is not job ${id}'s run; result refused`);
    return { status: 403, body: { success: false, error: "not this job's run" } };
  }
  if (delivered) {
    log.info(`[scheduled-jobs/result] Job ${id}: session ${run.sid} already delivered; ignoring a repeat`);
    return { status: 200, body: { success: true } };
  }
  log.info(`[scheduled-jobs/result] Job ${id}: status=${payload.status}`);
  return { status: 200, body: { success: true }, after: () => deliverScheduledJobResult(id, stored, payload) };
}

async function deliverScheduledJobResult(id: string, stored: ScheduledJobResultPayload, payload: ScheduledJobResultPayload): Promise<void> {
  // A slow run that recovery replaced: the other one's result and cards are the job's. Before its rows
  // are written: recovery delivers this run's saved result if the other one brings none.
  if (payload.sessionId && (await isReplacedRun(payload.sessionId).catch(() => false))) {
    log.info(`[scheduled-jobs/result] Job ${id}: ignoring the result of replaced run ${payload.sessionId}`);
    return;
  }
  const errorClass = payload.error ? runErrorClass(payload.error) : null;

  // Finalize AgentRun + save assistant ChatMessage (fire-and-forget)
  if (payload.sessionId) {
    const status = payload.status === "completed" ? "completed" : "failed";
    agentRunRepository.finalize(payload.sessionId, {
      status,
      result: stored.result ?? null,
      error: payload.error ?? null,
      ...(payload.provider !== undefined ? { provider: payload.provider } : {}),
      ...(payload.model !== undefined ? { model: payload.model } : {}),
      ...(payload.toolsUsed ? { toolsUsed: payload.toolsUsed } : {}),
      ...clawMetricsFields(stored),
    }).catch(() => {});

    if (payload.result?.trim() || payload.attachments?.length) {
      const run = await agentRunRepository.findBySessionId(payload.sessionId).catch(() => null);
      if (run?.conversationId && run.agentSlug && run.userId) {
        await chatMessageRepository.create({
          conversationId: run.conversationId,
          agentSlug: run.agentSlug,
          userId: run.userId,
          role: "assistant",
          content: stored.result ?? "",
          status: "completed",
          orgId: run.orgId ?? null,
        }).catch((err) => {
          log.warn(`[scheduled-jobs/result] Job ${id}: failed to persist assistant message:`, err instanceof Error ? err.message : err);
        });
      }
    }
  }

  // Persist run result — find existing run by sessionId or create new
  try {
    if (payload.sessionId) {
      const updated = await prisma.scheduledJobRun.updateMany({
        where: { scheduledJobId: id, sessionId: payload.sessionId },
        data: {
          status: payload.status ?? "unknown",
          result: stored.result ?? null,
          error: errorClass,
          completedAt: new Date(),
        },
      });
      if (updated.count === 0) {
        await prisma.scheduledJobRun.create({
          data: {
            scheduledJobId: id,
            sessionId: payload.sessionId,
            status: payload.status ?? "unknown",
            result: stored.result ?? null,
            error: errorClass,
            completedAt: new Date(),
          },
        });
      }
    } else {
      await prisma.scheduledJobRun.create({
        data: {
          scheduledJobId: id,
          status: payload.status ?? "unknown",
          result: stored.result ?? null,
          error: errorClass,
          completedAt: new Date(),
        },
      });
    }
  } catch (err) {
    log.error(`[scheduled-jobs/result] Failed to persist run for job ${id}:`, err);
  }

  const row = await prisma.scheduledJob.findUnique({ where: { id } });
  if (!row) {
    log.warn(`[scheduled-jobs/result] Job ${id} not found`);
    return;
  }

  if (payload.sessionId && payload.status === "completed") {
    const completion = await handleRunCompletion(payload.sessionId, "completed").catch((err) => {
      log.warn(`[scheduled-jobs/result] handleRunCompletion completed failed for ${payload.sessionId}:`, err instanceof Error ? err.message : err);
      return null;
    });
    // A slow run that recovery replaced: the other one's result and cards are the job's. When
    // recovery gave up (exhausted) there is no other, so a late result still counts.
    if (completion?.stale && !completion.exhausted) {
      log.info(`[scheduled-jobs/result] Job ${id}: ignoring the result of replaced run ${payload.sessionId}`);
      return;
    }
  } else if (payload.sessionId && payload.status === "cancelled" && (await anyRunStopped([payload.sessionId]))) {
    // Stopped by someone: it isn't started again, and there is no failure to tell of.
    await cancelRunRecovery(payload.sessionId).catch((err) => log.warn(`[scheduled-jobs/result] recovery of ${payload.sessionId} not cancelled:`, err instanceof Error ? err.message : err));
    log.info(`[scheduled-jobs/result] Job ${id}: run ${payload.sessionId} was stopped`);
    return;
  } else if (payload.sessionId) {
    const recoveryFailure = await handleRunCompletion(payload.sessionId, "failed", payload.error ?? payload.status ?? "failed").catch((err) => {
      log.warn(`[scheduled-jobs/result] handleRunCompletion failed for ${payload.sessionId}:`, err instanceof Error ? err.message : err);
      return null;
    });
    // A run that recovery replaced: the other one's result is the job's.
    if (recoveryFailure?.stale && !recoveryFailure.exhausted) return;
    if (recoveryFailure?.retried) {
      log.info(`[scheduled-jobs/result] Job ${id}: failure queued recovery retry (${recoveryFailure.retriesUsed}/${recoveryFailure.maxRetries})`);
      return;
    }
    // Lock contention is transient (the original run is still holding the
    // conversation's session lock) — recovery defers/queues it; never alarm
    // the thread with a failure notice. Only reachable without recovery
    // state (recovery handles it above via retried:true) or after deferral
    // exhaustion, which recovery reports separately.
    if (isSessionLockedError(payload.error)) {
      log.info(`[metric] name=scheduled_run_outcome status=deferred agent=${row.agentSlug} job=${id}`);
      log.info(`[scheduled-jobs/result] Job ${id}: session_locked — deferred, no failure notice`);
      return;
    }
  }

  const finalizedStatus = payload.status === "completed" ? "completed" : "failed";
  log.info(`[metric] name=scheduled_run_outcome status=${finalizedStatus} agent=${row.agentSlug} job=${id}`);

  if (isRetiredReplyMode(row.replyMode)) {
    log.warn(`[scheduled-jobs/result] Job ${id}: result not sent, the chat it answers in is no longer supported`);
    return;
  }

  if (payload.status !== "completed") {
    // Genuine failure (recovery exhausted or not retryable) — tell the thread.
    await postScheduledFailureNotice(row, payload.error ?? payload.status).catch((err) => {
      log.warn(`[scheduled-jobs/result] Job ${id}: failed to post failure notice:`, err instanceof Error ? err.message : err);
    });
    return;
  }
  const hasCards = Array.isArray(payload.pendingActions) && payload.pendingActions.length > 0;
  if (!payload.result && !payload.attachments?.length && !hasCards) {
    // Completed with nothing to deliver — not a failure; do not alarm the thread.
    log.info(`[scheduled-jobs/result] Job ${id}: completed with empty result — nothing to post`);
    return;
  }

  // Resolve agent's Spaces app token scoped to the job's org.
  const agent = await prisma.agent.findFirst({
    where: { slug: row.agentSlug, orgId: row.orgId },
  });
  if (!agent) {
    log.error(`[scheduled-jobs/result] Agent ${row.agentSlug} not found`);
    return;
  }

  let effectiveWorkspaceId = row.workspaceId;

  if (!effectiveWorkspaceId) {
    // No request here (job-owner row lookup at fire time): the unscoped
    // resolution relies on the user having a single active Spaces identity.
    const resolvedWorkspaceId = await getWorkspaceIdForUser(row.userId, "scheduled-job");
    if (resolvedWorkspaceId) {
      await prisma.scheduledJob.update({
        where: { id: row.id },
        data: { workspaceId: resolvedWorkspaceId },
      });
      effectiveWorkspaceId = resolvedWorkspaceId;
      log.info(`[scheduled-jobs/result] Job ${id}: backfilled workspaceId=${resolvedWorkspaceId} from Spaces user row`);
    }
  }

  // Posts as the agent's bot in the job's workspace (fresh token per call).
  const bot: BotRef = { clawAgentId: agent.id, workspaceId: effectiveWorkspaceId ?? null };
  const botAuth = effectiveWorkspaceId ? await getAgentBotAuth(agent.id, effectiveWorkspaceId) : null;
  if (effectiveWorkspaceId && !botAuth) {
    log.error(`[scheduled-jobs/result] Job ${id}: agent ${row.agentSlug} is not added to workspace ${effectiveWorkspaceId}; result not delivered`);
    return;
  }
  const spacesAppUserId = botAuth?.botUserId ?? "";

  // Deterministic tagging for scheduled results: bare `@Name` / `@email` / `@dotted.handle`
  // shorthand is looked up as the job's agent in the job's workspace, then expanded to the HTML
  // span. Degrades gracefully: no workspace → bracketed forms still expand; misses stay as text.
  let resultText = payload.result || (hasCards ? "This job wants to do something that needs approval." : "");
  if (effectiveWorkspaceId) {
    try {
      resultText = await resolveUnboundMentions(
        resultText,
        buildSpacesMentionLookups({ clawAgentId: agent.id, workspaceId: effectiveWorkspaceId }),
      );
    } catch (err) {
      log.warn(`[scheduled-jobs/result] Job ${id}: mention resolution failed, posting unresolved text:`, err instanceof Error ? err.message : err);
    }
  }
  resultText = cleanSpacesAnswer(expandSpacesMentions(resultText));
  try {
    // Spaces' app API requires `workspaceId` on postMessage and openDm. We
    // capture it at job-creation time (scheduled_jobs.workspaceId). Rows
    // created before that column existed have null workspaceId — surface a
    // clear error so the user knows to recreate the job.
    if (!effectiveWorkspaceId) {
      log.error(`[scheduled-jobs/result] Job ${id}: missing workspaceId on row — Spaces will reject delivery. Recreate the job.`);
      return;
    }

    // Where the result went: its approval cards follow it. Empty: the person's DM.
    let cardsIn = { channelId: "", conversationId: "" };
    if (row.replyMode === "channel" && (row.targetChannelId || row.channelId)) {
      const postChannelId = row.targetChannelId ?? row.channelId!;
      const { conversationId } = await deliverToJobThread(
        {
          jobId: row.id,
          channelId: postChannelId,
          workspaceId: effectiveWorkspaceId,
          spacesAppUserId,
          bot,
        },
        { label: row.label, nextRunAt: nextFireDate(row) },
        {
          kind: "output",
          markdownText: resultText,
          ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
        },
      );
      cardsIn = { channelId: postChannelId, conversationId };
      log.info(`[scheduled-jobs/result] Posted result to job thread in channel ${postChannelId}${row.targetChannelId ? " (override)" : ""}`);
    } else if (row.channelId && row.conversationId) {
      // Reply in the original thread (default "thread" mode)
      if (payload.attachments?.length) {
        await spacesBot("files/filesUpload", {
          body: {
            channelId: row.channelId,
            conversationId: row.conversationId,
            userId: spacesAppUserId,
            workspaceId: effectiveWorkspaceId,
            markdownText: resultText,
            metadata: { contentFormat: "markdown" },
          },
          files: botFiles(payload.attachments),
        }, bot);
      } else {
        await postAgentMessage(bot, { channelId: row.channelId, conversationId: row.conversationId, markdownText: resultText, metadata: { contentFormat: "markdown" } });
      }

      cardsIn = { channelId: row.channelId, conversationId: row.conversationId };
      log.info(`[scheduled-jobs/result] Posted result to thread ${row.conversationId}`);
    } else if (row.userId) {
      // DM the user. row.userId is Claw-canonical; Spaces keys DMs by its
      // workspace-scoped ids.
      const dmTarget = await spacesUserIdForClawUser(row.userId, effectiveWorkspaceId);
      const dmResult = (await spacesAppFetch("/channel/openDm", {
        targetUserId: dmTarget,
        workspaceId: effectiveWorkspaceId,
      }, bot)) as { channelId: string };

      await postAgentMessage(bot, { channelId: dmResult.channelId, markdownText: resultText, metadata: { contentFormat: "markdown" } });

      cardsIn = { channelId: dmResult.channelId, conversationId: "" };
      log.info(`[scheduled-jobs/result] DM'd result to user ${row.userId}`);
    }
    if (hasCards) {
      const { postRunApprovalCards } = await import("./webhook.js");
      const sent = await postRunApprovalCards(
        payload.pendingActions,
        {
          ...cardsIn,
          agentSlug: agent.slug,
          agentOrgId: agent.orgId,
          senderId: row.userId,
          workspaceId: effectiveWorkspaceId,
          spacesAppId: agent.spacesAppId ?? "",
          spacesAppUserId,
        },
        bot,
      );
      const total = (payload.pendingActions as unknown[]).length;
      if (sent < total && cardsIn.channelId) {
        await postAgentMessage(bot, {
          channelId: cardsIn.channelId,
          conversationId: cardsIn.conversationId,
          markdownText: `I couldn't post ${total - sent} of ${total} approval card${total > 1 ? "s" : ""}, so ${total - sent > 1 ? "those actions" : "that action"} won't run.`,
          metadata: { contentFormat: "markdown" },
        });
      }
    }
  } catch (err) {
    log.error(`[scheduled-jobs/result] Failed to deliver result for job ${id}:`, err);
  }
}

export { router as scheduledJobsRouter };
