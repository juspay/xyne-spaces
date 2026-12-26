import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { MessagingChannelKey } from "../surfaces/messaging/plugin.js";
import { prisma, type AppTransactionClient } from "../db.js";
import { formatDayIST } from "../lib/ist-time.js";
import { PLATFORM_TEXT } from "../lib/transit.js";
import { persistRunStats, summarizeRun, type RunStatsTarget } from "../lib/tool-stats.js";
import { createLogger } from "../logger.js";
import { userIdFilter } from "./userIdFilter.js";
import { rawScope } from "../acl/raw-scope.js";
import { currentPrincipal, runAs, type Principal } from "../acl/principal.js";
import { deleteNamedTexts, heldOwnerOfRun, sealHeld, storeText } from "../lib/data-plane.js";
import { RUN_ERROR_CLASSES, runErrorClass } from "../lib/run-error-class.js";

const log = createLogger("agent-run");

// Postgres `jsonb` rejects the NUL character (U+0000) inside string values
// ("unsupported Unicode escape sequence "). Sandbox tool output (grep on
// binary, etc.) regularly contains NULs, so an un-sanitized appendToolInvocation
// throws on every such tool call. Strip NULs from every string in the value.
function stripNulDeep(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\u0000/g, "");
  if (Array.isArray(value)) return value.map(stripNulDeep);
  if (value && typeof value === "object") {
    const out = new Map<string, unknown>();
    for (const [k, v] of Object.entries(value)) out.set(k, stripNulDeep(v));
    return Object.fromEntries(out);
  }
  return value;
}

// Upper bound on retained tool-invocation rows per run. The column is rewritten
// in full on every progress event (read-modify-write), so it must not grow
// without limit on a heavy investigation. Keep the most recent rows.
const MAX_TOOL_INVOCATIONS = Number(process.env["MAX_TOOL_INVOCATIONS"] ?? 1000);

function sanitizeMetricValue(v: string | number | boolean): string {
  return String(v).replace(/\s+/g, "_").slice(0, 120);
}

/**
 * Per-session write lock backed by a Postgres advisory lock.
 *
 * Why this is needed: every `pushInvocation` from claw fires `appendToolInvocation`
 * as a separate HTTP request handled in parallel. Each one does
 *   findUnique → modify in JS → update
 * with NO transactional locking on the column. When a subagent fires N child
 * tools concurrently (e.g. 6 spaces-messages calls inside one parent), the
 * later writes clobber earlier ones — observed symptom: only 2–3 of 6 child
 * invocations persist; the rest vanish along with their citations, breaking
 * every `[clf-functions.X:N#K]` chip whose toolCallId was dropped.
 *
 * Implementation: opens a Prisma transaction and acquires
 * `pg_advisory_xact_lock(hashtext('agent_run:' || sessionId))` as the first
 * statement. The lock is held until the transaction commits / rolls back —
 * any other connection (same pod or different pod) trying to acquire the
 * same key blocks until then. This makes the serialization correct across
 * horizontally-scaled claw-auth replicas, not just within one process.
 *
 * Trade-offs:
 *  - `hashtext` is a 32-bit hash; two unrelated sessionIds can collide and
 *    serialize unnecessarily — a perf nit, not a correctness issue.
 *  - The whole callback runs inside the transaction, so its DB ops MUST use
 *    the passed `tx` client (not the global `prisma`) — otherwise they run
 *    on a different connection and don't see / aren't covered by the lock.
 *  - Default Prisma tx timeout is 5s; we bump it because the wait queue can
 *    grow when a subagent fires many children at once.
 */
const LOCK_NAMESPACE = "agent_run";

async function withSessionWriteLock<T>(
  sessionId: string,
  fn: (tx: AppTransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const lockKey = `${LOCK_NAMESPACE}:${sessionId}`;
      // pg_advisory_xact_lock takes bigint; hashtext returns int4 which
      // Postgres widens implicitly. Released on commit/rollback — no
      // explicit unlock needed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      return fn(tx);
    },
    {
      // Total time the transaction (queue wait + work) may take. Bumped from
      // the 5s default because a busy session can queue many concurrent
      // appends behind one in-flight transaction.
      timeout: 30_000,
      // Max time the request will wait for a pool connection before opening
      // the transaction. Default 2s is fine; keep explicit for clarity.
      maxWait: 5_000,
    },
  );
}

const TOOL_INVOCATION_FLUSH_MS = Number(process.env["TOOL_INVOCATION_FLUSH_MS"] ?? 2000);

interface PendingToolInvocations {
  entries: Map<string, Record<string, unknown>>;
  /** Who sent them (the run, on its progress callback): the flush writes as them, also at shutdown. */
  principal: Principal | undefined;
  waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }>;
  timer: NodeJS.Timeout | null;
}

const pendingToolInvocations = new Map<string, PendingToolInvocations>();
const inflightToolInvocationFlushes = new Map<string, Promise<void>>();
let anonymousInvocationSeq = 0;

function invocationKey(inv: Record<string, unknown>): string {
  const id = inv["toolCallId"];
  if (id) return `id:${String(id)}`;
  anonymousInvocationSeq += 1;
  return `anon:${anonymousInvocationSeq}`;
}

function supersedes(incoming: Record<string, unknown>, current: Record<string, unknown>): boolean {
  return !(incoming["status"] === "running" && current["status"] !== undefined && current["status"] !== "running");
}

export function mergeToolInvocations(
  existing: Array<Record<string, unknown>>,
  batch: Array<Record<string, unknown>>,
  max: number = MAX_TOOL_INVOCATIONS,
): Array<Record<string, unknown>> {
  const next = [...existing];
  const indexById = new Map<unknown, number>();
  next.forEach((inv, i) => {
    if (inv["toolCallId"]) indexById.set(inv["toolCallId"], i);
  });
  for (const inv of batch) {
    const id = inv["toolCallId"];
    const at = id ? indexById.get(id) : undefined;
    if (at !== undefined) {
      if (supersedes(inv, next[at] as Record<string, unknown>)) next[at] = inv;
    } else {
      next.push(inv);
      if (id) indexById.set(id, next.length - 1);
    }
  }
  return next.length > max ? next.slice(next.length - max) : next;
}

async function writePendingToolInvocations(sessionId: string): Promise<void> {
  const pending = pendingToolInvocations.get(sessionId);
  if (!pending || pending.entries.size === 0) return;
  pendingToolInvocations.delete(sessionId);
  if (pending.timer) clearTimeout(pending.timer);
  const batch = [...pending.entries.values()];
  const write = () => withSessionWriteLock(sessionId, async (tx) => {
    const run = await tx.agentRun.findUnique({ where: { sessionId }, select: { toolInvocations: true } });
    const existing = Array.isArray(run?.toolInvocations)
      ? (run!.toolInvocations as Array<Record<string, unknown>>)
      : [];
    await tx.agentRun.update({
      where: { sessionId },
      data: { toolInvocations: mergeToolInvocations(existing, batch) as Prisma.InputJsonValue },
    });
  });
  try {
    await (pending.principal ? runAs(pending.principal, write) : write());
    for (const waiter of pending.waiters) waiter.resolve();
  } catch (err) {
    log.warn(
      `[agent-run] tool invocation flush failed session=${sessionId} batch=${batch.length}: ${err instanceof Error ? err.message : String(err)}`,
    );
    for (const waiter of pending.waiters) waiter.reject(err);
  }
}

function flushToolInvocations(sessionId: string): Promise<void> {
  const prior = inflightToolInvocationFlushes.get(sessionId) ?? Promise.resolve();
  const run = prior.then(() => writePendingToolInvocations(sessionId));
  inflightToolInvocationFlushes.set(sessionId, run);
  return run.finally(() => {
    if (inflightToolInvocationFlushes.get(sessionId) === run) inflightToolInvocationFlushes.delete(sessionId);
  });
}

async function flushAllToolInvocations(): Promise<void> {
  await Promise.all([...pendingToolInvocations.keys()].map((sessionId) => flushToolInvocations(sessionId)));
}

function enqueueToolInvocation(sessionId: string, invocation: unknown): Promise<void> {
  const inv = stripNulDeep(invocation) as Record<string, unknown>;
  let pending = pendingToolInvocations.get(sessionId);
  if (!pending) {
    pending = { entries: new Map(), principal: currentPrincipal(), waiters: [], timer: null };
    pendingToolInvocations.set(sessionId, pending);
  }
  const key = invocationKey(inv);
  const buffered = pending.entries.get(key);
  if (!buffered || supersedes(inv, buffered)) pending.entries.set(key, inv);
  const target = pending;
  const done = new Promise<void>((resolve, reject) => target.waiters.push({ resolve, reject }));
  if (!target.timer) {
    target.timer = setTimeout(() => {
      void flushToolInvocations(sessionId);
    }, TOOL_INVOCATION_FLUSH_MS);
    target.timer.unref?.();
  }
  return done;
}

/** Inclusive window for time-series padding. `null` = all time (unbounded left). */
export type TimeWindow = { start: Date; end: Date } | null;

export type RunDelivery = Pick<StartRunInput, "callbackUrl" | "resultKey">;

/** A result is stored within seconds of being taken: after this its pod is gone. */
export const RETAKE_RESULT_MS = 10 * 60_000;

export interface StartRunInput {
  sessionId: string;
  userId: string;
  agentSlug: string;
  orgId: string;
  triggerSource: "spaces" | "scheduled" | "chat" | "api" | "automation" | "slack" | "proactivity" | "app" | "delegation" | MessagingChannelKey;
  task: string;
  conversationId?: string | null;
  scheduledJobId?: string | null;
  channelId?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  fastMode?: boolean | null;
  metadata?: unknown;
  /** Delegated runs only: the caller's session, agent and tool call. */
  parentSessionId?: string | null;
  parentAgentSlug?: string | null;
  parentToolCallId?: string | null;
  /** The run's binding (AgentRun.rootSessionId, canvasConversationId, workspaceId). The root
   *  defaults to the run's own session. */
  rootSessionId?: string | null;
  canvasConversationId?: string | null;
  workspaceId?: string | null;
  /** Where its result goes when that is claw-auth itself, and what the runtime saves it under (services/unfinished-runs.ts). */
  callbackUrl?: string | null;
  resultKey?: string | null;
  /** A retry of a run that used its person's own credential: it resumes that run's session, so it is as private. */
  usedUserToken?: boolean;
}

export interface FinalizeRunInput {
  status: "completed" | "failed" | "cancelled";
  result?: string | null;
  error?: string | null;
  reasoning?: string | null;
  provider?: string | null;
  model?: string | null;
  toolsUsed?: string[];
  toolInvocations?: unknown;    // Prisma JSON — array of tool call details
  tokenUsage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  /** Wall-clock breakdown from claw — see xyne-claw LatencyMetrics. */
  latency?: {
    totalMs?: number;
    llmTotalMs?: number;
    llmDecodeMs?: number;
    llmWaitMs?: number;
    llmTurns?: number;
    llmRetries?: number;
    firstTurnTtftMs?: number;
    tokensPerSec?: number;
    toolMs?: number;
    lastRetryReason?: string;
  };
  /** Links this run to the specific assistant ChatMessage it produced. Set by
   *  the chat callback so the messages endpoint can pair runs ↔ assistants
   *  deterministically once branching introduces multiple assistant siblings. */
  chatMessageId?: string | null;
  fastMode?: boolean | null;
  /** Run-level citation-reflection outcome; merged into `metadata.citationReflection`. */
  citationReflection?: {
    outcome?: string;
    initialCited?: boolean;
    sourcesWereCiteable?: boolean;
    finalCited?: boolean;
    rounds?: number;
  };
  /** Per-LLM-call series from claw, stored as-is (shape owned by xyne-claw's llm-turn-stats.ts). */
  llmCalls?: unknown;
  /** A data-plane run's valid citation tokens (`[clf-<call>#n]`, ids and numbers only); merged
   *  into `metadata.citationTokens` so a transit browser can check the answer it opens. */
  citationTokens?: string[];
  judge?: { backend?: string | null; calls?: number; failed?: number; compactionCalls?: number };
}

/** The metrics half of a claw terminal callback; `clawMetricsFields` is the single reader every finalize caller spreads. */
export interface ClawMetricsPayload {
  toolInvocations?: unknown;
  tokenUsage?: FinalizeRunInput["tokenUsage"];
  latency?: FinalizeRunInput["latency"];
  citationReflection?: FinalizeRunInput["citationReflection"];
  llmCalls?: unknown;
  citationTokens?: unknown;
  provider?: unknown;
  model?: unknown;
  toolsUsed?: unknown;
  judge?: FinalizeRunInput["judge"];
}

type ClawMetricsFields = Pick<
  FinalizeRunInput,
  "toolInvocations" | "tokenUsage" | "latency" | "citationReflection" | "llmCalls" | "citationTokens" | "provider" | "model" | "toolsUsed" | "judge"
>;

const nonEmptyString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
// Non-empty, so a call site's own `toolsUsed ?? []` pick stays authoritative.
const stringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string");

/** Picks the fields a callback carried; absent stays ABSENT because finalize() writes a column only when its key is present. */
export function clawMetricsFields(payload: ClawMetricsPayload | Record<string, unknown>): ClawMetricsFields {
  const p = payload as ClawMetricsPayload;
  const citationTokens = z.array(z.string()).safeParse(p.citationTokens).data;
  return {
    ...(p.toolInvocations !== undefined ? { toolInvocations: p.toolInvocations } : {}),
    ...(p.tokenUsage ? { tokenUsage: p.tokenUsage } : {}),
    ...(p.latency ? { latency: p.latency } : {}),
    ...(p.citationReflection ? { citationReflection: p.citationReflection } : {}),
    ...(p.llmCalls !== undefined ? { llmCalls: p.llmCalls } : {}),
    ...(citationTokens ? { citationTokens } : {}),
    // Type-guarded: handlers pass request bodies through unchecked.
    ...(nonEmptyString(p.provider) ? { provider: p.provider } : {}),
    ...(nonEmptyString(p.model) ? { model: p.model } : {}),
    ...(stringArray(p.toolsUsed) ? { toolsUsed: p.toolsUsed } : {}),
    ...(p.judge && typeof p.judge === "object" ? { judge: p.judge } : {}),
  };
}

/** Matches xyne-claw's MAX_LLM_CALLS: the series a single run may store. */
export const MAX_STORED_LLM_CALLS = 200;

/**
 * Caps the per-call series (first calls kept, like claw's merge) and reports the dropped count.
 * `lastModel` backs up a callback that omitted `model`.
 */
export function prepareLlmCalls(llmCalls: unknown): { calls: unknown[] | undefined; dropped: number; lastModel: string | undefined } {
  if (!Array.isArray(llmCalls) || llmCalls.length === 0) return { calls: undefined, dropped: 0, lastModel: undefined };
  let lastModel: string | undefined;
  for (let i = llmCalls.length - 1; i >= 0; i--) {
    const m = (llmCalls[i] as { m?: unknown } | null)?.m;
    if (nonEmptyString(m)) { lastModel = m; break; }
  }
  const dropped = Math.max(0, llmCalls.length - MAX_STORED_LLM_CALLS);
  return { calls: dropped > 0 ? llmCalls.slice(0, MAX_STORED_LLM_CALLS) : llmCalls, dropped, lastModel };
}

/**
 * Filter shape shared by the two paged run listings (GET /runs/paged) that back
 * the agent Activity tab and the admin cross-agent Runs page.
 *
 * `orgId` is REQUIRED whenever `scope === "all"`. The route asserts it and
 * fails the request closed; `buildRunListWhere` asserts it again, because an
 * undefined org silently WIDENS a scope=all query to every tenant instead of
 * narrowing it — the one failure mode here that leaks across organisations.
 * `userId` is a scope=all-only ADDITIONAL filter: under scope=own the
 * requester's own id is the only scope there is.
 */
export interface RunListFilter {
  /** The caller's verified id forms (canonical + raw Spaces alias) — rows may
   *  be keyed by either. */
  requesterIds: string[];
  scope: "own" | "all";
  orgId?: string;
  agentSlug?: string;
  /** Admin's explicit target-user filter (scope=all only) — again every id
   *  form the target's rows may be keyed by. */
  userIds?: string[];
  status?: string;
  from: Date;
  to: Date;
  /** Case-insensitive sessionId PREFIX. When set the date window is dropped —
   *  see buildRunListWhere. */
  sessionIdPrefix?: string;
  /** True only when the route proved the caller is an admin of the run's org, i.e. entitled
   *  to the CROSS-AGENT listing. Never used to widen the row query — only
   *  `listPagedFacets` reads it, to decide whether dropping `agentSlug` is a
   *  dropdown fix or a privilege escalation. See the comment there. */
  admin?: boolean;
}

/**
 * Single source of truth for the paged-listing WHERE clause. `listPaged` and
 * `listPagedFacets` MUST both go through it.
 *
 * The `usedUserToken` OR-guard is already triplicated across `listAllForAgent`,
 * `listByConversation` and `listSessionAclForConversation`; a fourth hand-rolled
 * copy that drifts is exactly how a run which fetched another user's private
 * OAuth token becomes readable by a different admin. One builder, two callers,
 * nothing to drift.
 */
function buildRunListWhere(f: RunListFilter): Prisma.AgentRunWhereInput {
  // Half-open window: `lt` on the upper bound so a caller passing an exact
  // day boundary as both `to` of one page and `from` of the next can't
  // double-count the run that started on the tick.
  //
  // A sessionId lookup DROPS the window entirely. A session id names one run
  // that already exists; intersecting it with "the last 30 days" makes the
  // search silently fail for the older run the user is holding an id for,
  // which reads as "search is broken" rather than "your date filter excluded
  // it". Scope/org/usedUserToken still apply below, so this widens what you
  // can FIND, never what you are allowed to see.
  const idLookup = !!f.sessionIdPrefix;
  const window = idLookup
    ? { sessionId: { startsWith: f.sessionIdPrefix as string, mode: "insensitive" as const } }
    : { startedAt: { gte: f.from, lt: f.to } };

  if (f.scope === "own") {
    // No orgId predicate — userId already implies the org, and adding one
    // would diverge from listByUser / listByUserLight for no
    // gain while pushing the query off the (userId, startedAt) index.
    return {
      ...userIdFilter(f.requesterIds),
      ...window,
      ...(f.status ? { status: f.status } : {}),
      ...(f.agentSlug ? { agentSlug: f.agentSlug } : {}),
    };
  }

  if (!f.orgId) {
    // Never degrade to "no org predicate": that returns every organisation's
    // runs — task text and conversationIds included — to one org's admin.
    throw new Error("buildRunListWhere: orgId is required for scope=all");
  }
  return {
    ...(f.agentSlug ? { agentSlug: f.agentSlug } : {}),
    orgId: f.orgId,
    ...window,
    ...(f.status ? { status: f.status } : {}),
    AND: [
      // The user filter is an ADDITIONAL term, never a replacement for the
      // token guard below: "show me Asha's runs" must not hand over the ones
      // Asha ran under her own OAuth token (mail/calendar/drive content).
      ...(f.userIds && f.userIds.length > 0 ? [userIdFilter(f.userIds)] : []),
      { OR: [userIdFilter(f.requesterIds), { usedUserToken: false }] },
    ],
  };
}

/**
 * Deliberately light projection for the paged listings — same discipline as
 * `listByUserLight`, for the same reason.
 *
 * `toolInvocations` is EXCLUDED and must stay excluded: it is JSON, routinely
 * hundreds of KB per row, and 50 rows of it is precisely the payload disaster
 * `listByUserLight` was created to prevent. `result`, `error`, `toolsUsed` and
 * the whole latency block are excluded too — no list row renders them, and a
 * caller that genuinely needs them already has `getRun`. `usedUserToken` is an
 * ACL input, not a client field, so it is never selected.
 */
const RUN_LIST_SELECT = {
  id: true,
  sessionId: true,
  userId: true,
  agentSlug: true,
  triggerSource: true,
  status: true,
  task: true,
  conversationId: true,
  channelId: true,
  startedAt: true,
  completedAt: true,
  tokensIn: true,
  tokensOut: true,
  rating: true,
  // Who delegated this run, so the panel can mark it as a child and link back.
  parentSessionId: true,
  parentAgentSlug: true,
} satisfies Prisma.AgentRunSelect;

/** Upper bound on task text shipped per list row. Not `listByAgentSlug`'s 240:
 *  the UI-only search matches on task text, and a 240-char cap would make that
 *  search a lie for long prompts. 2000 x 100 rows is ~200 KB worst case. */
const RUN_LIST_TASK_CAP = 2000;

/** What finalize hands to recordRunStats once its transaction has committed. */
interface PendingRunStats {
  run: RunStatsTarget;
  invocations: unknown[];
  answer: string | null;
  llmCalls: unknown[] | undefined;
  toolsUsed: readonly string[] | null;
  citationOutcome: string | null;
}

const inflightRunStats = new Set<Promise<void>>();

/**
 * Writes a finished run's metrics rows after finalize commits, outside its transaction and lock.
 * Failures are logged, not thrown; the backfill writes any missing row.
 * Summarises the MERGED invocations finalize stored; a run with no tools still gets an empty summary.
 */
function recordRunStats(sessionId: string, pending: PendingRunStats): void {
  const write: Promise<void> = (async () => {
    const summary = summarizeRun(pending.invocations, pending.answer);
    await prisma.$transaction(
      (tx) => persistRunStats(tx as unknown as Prisma.TransactionClient, [{
        run: pending.run,
        summary,
        llmCalls: pending.llmCalls ? (stripNulDeep(pending.llmCalls) as unknown[]) : undefined,
        toolsUsed: pending.toolsUsed,
        citationOutcome: pending.citationOutcome,
        invocations: pending.invocations,
      }]),
      { timeout: 10_000, maxWait: 5_000 },
    );
  })()
    .catch((err: unknown) => {
      log.warn(`[agent-run] metrics rows not written session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`, {
        event: "agent_run_stats_failed",
        sessionId,
      });
    })
    .finally(() => {
      inflightRunStats.delete(write);
    });
  inflightRunStats.add(write);
}

/** Resolves once every metrics write finalize has started so far has settled. */
export function settleRunStatsWrites(): Promise<void> {
  return Promise.all([...inflightRunStats]).then(() => undefined);
}

/** A rating comment as a stored text (G4) its rater and the agent's editors open; null for none, and a cleared one goes. */
async function storedRatingComment(where: Prisma.AgentRunWhereInput, comment: string | null | undefined): Promise<string | null> {
  const run = await prisma.agentRun.findFirst({ where, select: { id: true, orgId: true, userId: true, agentSlug: true, ratingComment: true } });
  if (!run) return null;
  const actor = { orgId: run.orgId, userId: run.userId };
  if (!comment?.trim()) {
    // The thumb is saved even when the plane can't delete the old comment now.
    await deleteNamedTexts(actor, [run.ratingComment]).catch((err: unknown) =>
      log.warn(`[agent-run] old rating comment not deleted run=${run.id}: ${err instanceof Error ? err.message : String(err)}`),
    );
    return null;
  }
  const { agentId } = await heldOwnerOfRun(run);
  if (!agentId) return null;
  return (await storeText(actor, "rating-comment", { ...actor, agentId, runId: run.id }, { plain: comment, reason: "rating" })).marker;
}

/**
 * The error and retry-reason texts of a run, sealed for its owner (G4); the columns hold only
 * their class. A run with no conversation, or a plane that fails, keeps the class and no detail.
 */
async function sealedErrorDetails(sessionId: string, texts: Array<string | null | undefined>): Promise<Array<string | null>> {
  const detail = texts.map((t) => (t && !RUN_ERROR_CLASSES.includes(t) ? t : null));
  if (detail.every((t) => t === null)) return detail;
  try {
    const run = await prisma.agentRun.findFirst({ where: { sessionId }, select: { orgId: true, userId: true, agentSlug: true, conversationId: true } });
    if (!run?.conversationId) return detail.map(() => null);
    const markers = await sealHeld(await heldOwnerOfRun(run), detail.filter((t): t is string => t !== null), "held");
    return detail.map((t) => (t === null ? null : markers.shift()!));
  } catch (err) {
    log.warn(`[agent-run] error detail not sealed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
    return detail.map(() => null);
  }
}

export const agentRunRepository = {
  start: async (input: StartRunInput) => {
    // Stamp the agent's active prompt version so quality/latency can later be
    // correlated to a specific prompt revision. Resolved here (one indexed
    // lookup by slug) so none of the 5 call sites need to thread it through.
    // Best-effort: a missing agent / unversioned prompt just leaves it null.
    const agent = await prisma.agent.findUnique({
      where: { orgId_slug: { orgId: input.orgId, slug: input.agentSlug } },
      select: { activePromptVersion: true },
    });
    try {
      const row = await prisma.agentRun.create({
        data: {
          sessionId: input.sessionId,
          userId: input.userId,
          agentSlug: input.agentSlug,
          triggerSource: input.triggerSource,
          task: input.task,
          status: "running",
          orgId: input.orgId,
          ...(agent?.activePromptVersion != null ? { promptVersion: agent.activePromptVersion } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          ...(input.scheduledJobId ? { scheduledJobId: input.scheduledJobId } : {}),
          ...(input.channelId ? { channelId: input.channelId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.projectName ? { projectName: input.projectName } : {}),
          ...(input.metadata !== undefined ? { metadata: input.metadata as Prisma.InputJsonValue } : {}),
          ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
          ...(input.parentAgentSlug ? { parentAgentSlug: input.parentAgentSlug } : {}),
          ...(input.parentToolCallId ? { parentToolCallId: input.parentToolCallId } : {}),
          rootSessionId: input.rootSessionId ?? input.sessionId,
          ...(input.canvasConversationId ? { canvasConversationId: input.canvasConversationId } : {}),
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
          ...(input.resultKey ? { resultKey: input.resultKey } : {}),
          ...(input.usedUserToken ? { usedUserToken: true } : {}),
        },
      });
      log.info(
        `[agent-run] start session=${input.sessionId} agent=${input.agentSlug} user=${input.userId} fastMode=${input.fastMode === true}`,
        {
          event: "agent_run_start",
          sessionId: input.sessionId,
          userId: input.userId,
          agentSlug: input.agentSlug,
          fastMode: input.fastMode === true,
          triggerSource: input.triggerSource,
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          ...(input.channelId ? { channelId: input.channelId } : {}),
          ...(input.projectId ? { projectId: input.projectId } : {}),
        },
      );
      log.info([
        "[metric]",
        "name=agent_run",
        "kind=count",
        "phase=start",
        `session=${sanitizeMetricValue(input.sessionId)}`,
        `agent=${sanitizeMetricValue(input.agentSlug)}`,
        `triggerSource=${sanitizeMetricValue(input.triggerSource)}`,
        `fastMode=${input.fastMode === true}`,
      ].join(" "));
      return row;
    } catch (err) {
      // Idempotent on the unique sessionId: when two paths race to register the
      // same run (e.g. /internal/run + its caller), the loser must not throw a
      // P2002 storm that buries real failures. Return the existing row instead.
      // The FIRST writer wins triggerSource; callers that need a specific
      // attribution should be the sole writer (pass __persistedByCaller).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        const existing = await prisma.agentRun.findUnique({ where: { sessionId: input.sessionId } });
        if (existing) return existing;
      }
      throw err;
    }
  },

  /**
   * A retry's row, written before it is dispatched: run `fromSessionId`'s binding (its root, job,
   * desk canvas and workspace), attribution and private mark copied, under the retry's own session and
   * conversation. Null when that run has no row: the retry is bound to nothing.
   */
  startRetry: async (fromSessionId: string, sessionId: string, conversationId: string) => {
    const from = await prisma.agentRun.findUnique({ where: { sessionId: fromSessionId } });
    if (!from) return null;
    return agentRunRepository.start({
      sessionId,
      userId: from.userId,
      agentSlug: from.agentSlug,
      orgId: from.orgId,
      triggerSource: from.triggerSource as StartRunInput["triggerSource"],
      task: from.task,
      conversationId,
      scheduledJobId: from.scheduledJobId,
      channelId: from.channelId,
      projectId: from.projectId,
      projectName: from.projectName,
      ...(from.metadata !== null ? { metadata: from.metadata } : {}),
      rootSessionId: from.rootSessionId ?? from.sessionId,
      canvasConversationId: from.canvasConversationId,
      workspaceId: from.workspaceId,
      usedUserToken: from.usedUserToken,
    });
  },

  /** Close a run that never reached a terminal callback. Guarded on status
   *  "running" so a late failure path can't flip a run the result callback has
   *  already finalized — same discipline as services/orphan-run-finalizer.ts.
   *  Returns the number of rows actually updated (0 = already terminal). */
  failIfRunning: async (sessionId: string, error: string) => {
    const res = await prisma.agentRun.updateMany({
      where: { sessionId, status: "running" },
      data: { status: "failed", error: runErrorClass(error), completedAt: new Date(), currentToolLabel: null },
    });
    return res.count;
  },

  /** Record where a run's result goes, on a row written before that was known. */
  setDelivery: async (sessionId: string, delivery: RunDelivery): Promise<number> =>
    (await prisma.agentRun.updateMany({ where: { sessionId }, data: delivery })).count,

  /** A session started again (a start that could not be queued, a step sent twice) is a run like a new one: true when there was one to reopen. */
  reopen: async (sessionId: string): Promise<boolean> =>
    (await prisma.agentRun.updateMany({
      where: { sessionId, status: { not: "running" } },
      data: { status: "running", startedAt: new Date(), completedAt: null, result: null, error: null, resultTakenAt: null, resultStatus: null },
    })).count > 0,

  /** End a run that is still "running" though its result was handled. */
  endIfRunning: async (sessionId: string, status: "completed" | "failed" | "cancelled", result?: string): Promise<number> =>
    (await prisma.agentRun.updateMany({
      where: { sessionId, status: "running" },
      data: { status, completedAt: new Date(), ...(result !== undefined ? { result } : {}) },
    })).count,

  /**
   * Take this run's result, before anything is stored or posted for it: one conditional write, so of
   * two copies, on any pods, one is taken. A completed result is still taken after a failed one. A run
   * left "running" by the pod that took its result can be taken again. True too for a run without a row.
   */
  takeResult: async (sessionId: string, status: "completed" | "failed" | "cancelled"): Promise<boolean> => {
    const now = new Date();
    const { count } = await prisma.agentRun.updateMany({
      where: {
        sessionId,
        OR: [
          // Not one that a pod of the previous version completed: that took it without a note here.
          { resultTakenAt: null, status: { not: "completed" } },
          { status: "running", resultTakenAt: { lt: new Date(now.getTime() - RETAKE_RESULT_MS) } },
          ...(status === "completed" ? [{ resultStatus: "failed" }] : []),
        ],
      },
      data: { resultTakenAt: now, resultStatus: status },
    });
    return count > 0 || !(await prisma.agentRun.findUnique({ where: { sessionId }, select: { id: true } }));
  },

  /** Set a run's task: its marker, written once the data plane holds the text
   *  (StartRunInput.onTask), and the /command that text starts with (`metadata.command`).
   *  Returns the rows updated. */
  setTask: async (sessionId: string, task: string, command?: string): Promise<number> => {
    const current = command ? (await prisma.agentRun.findFirst({ where: { sessionId }, select: { metadata: true } }))?.metadata : undefined;
    const metadata = command ? { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), command } : undefined;
    return (await prisma.agentRun.updateMany({ where: { sessionId }, data: { task, ...(metadata ? { metadata } : {}) } })).count;
  },

  /** Hard-delete one run row. Used only when a chat turn pre-created its run and
   *  the dispatch was then DEFERRED — another worker already owned the
   *  conversation and its run carries the answer. `deleteMany` (not `delete`) so
   *  a missing row is a no-op rather than a throw. */
  deleteBySessionId: (sessionId: string) => prisma.agentRun.deleteMany({ where: { sessionId } }),

  /** Record the tool label a run is currently on.
   *
   *  Guarded on status "running" — same discipline as failIfRunning above.
   *  Progress ticks can land AFTER the result callback finalized the run: a
   *  subagent's sticky-label timer outlives its parent by seconds, and the
   *  push is an unawaited fetch that cannot be cancelled. Ungated, such a
   *  straggler rewrote currentToolLabel on a finished run, so the Agent
   *  Control Center showed a completed run still "using" a tool. */
  updateProgress: (sessionId: string, currentToolLabel: string) =>
    prisma.agentRun.updateMany({
      where: { sessionId, status: "running" },
      data: { currentToolLabel },
    }),

  finalize: async (sessionId: string, input: FinalizeRunInput) => {
    // Merge toolInvocations instead of overwriting: the live-streamed array
    // (built via appendToolInvocation on every progress event) includes
    // nested subagent children. The callback's input.toolInvocations contains
    // only the parent agent's own calls. A naive overwrite would drop all
    // child rows on completion, making a just-reloaded chat look different
    // from what the user saw while streaming.
    //
    // Serialized via `withSessionWriteLock` (Postgres advisory lock) so
    // finalize doesn't race against a late-arriving appendToolInvocation —
    // the lock waits for in-flight appends on this sessionId (from any pod)
    // to commit before reading `existing`, guaranteeing finalize sees every
    // persisted invocation. All DB ops use `tx`.
    await flushToolInvocations(sessionId);
    // Sealing is a network call, so it stays outside the session write lock.
    const errorClass = input.error ? runErrorClass(input.error) : input.error;
    const retryClass = input.latency?.lastRetryReason ? runErrorClass(input.latency.lastRetryReason) : null;
    const [errorDetail, retryDetail] = await sealedErrorDetails(sessionId, [input.error, input.latency?.lastRetryReason]);
    const outcome = await withSessionWriteLock(sessionId, async (tx) => {
    let finalInvocations: unknown[] | undefined;
    // Always merge once the run is finalizing, even if the callback didn't
    // include its own toolInvocations — we still need to sweep stale
    // "running" placeholders (see below).
    const existingRow = await tx.agentRun.findUnique({
      where: { sessionId },
      select: { id: true, orgId: true, toolInvocations: true, toolsUsed: true, userId: true, agentSlug: true, metadata: true, model: true },
    });
    const existing = Array.isArray(existingRow?.toolInvocations)
      ? (existingRow!.toolInvocations as Array<Record<string, unknown>>)
      : [];
    const incoming = Array.isArray(input.toolInvocations)
      ? (input.toolInvocations as Array<Record<string, unknown>>)
      : [];
    // Dedupe union keyed by toolCallId (falls back to name+startedAt when the
    // provider didn't include a toolCallId). Preserve insertion order from the
    // existing (streamed) list — that's the temporal order the user saw.
    const keyFor = (inv: Record<string, unknown>): string =>
      String(inv["toolCallId"] ?? `${inv["toolName"] ?? ""}-${inv["startedAt"] ?? ""}`);
    const seen = new Set<string>();
    const merged: Array<Record<string, unknown>> = [];
    for (const inv of existing) {
      const k = keyFor(inv);
      if (!seen.has(k)) { seen.add(k); merged.push(inv); }
    }
    for (const inv of incoming) {
      const k = keyFor(inv);
      if (!seen.has(k)) { seen.add(k); merged.push(inv); }
    }
    // Sweep stale "running" placeholders: by the time finalize fires the run
    // is terminal, so nothing can still be in flight. A lingering "running"
    // row is proof of a dropped tool_execution_end push (network blip, proc
    // restart). Mark it completed with an explanatory result so the UI stops
    // showing a spinner and the child counts ("N done · M running") are honest.
    if (merged.length > 0) {
      for (const inv of merged) {
        if (inv["status"] === "running") {
          inv["status"] = "completed";
          if (!inv["result"]) inv["result"] = PLATFORM_TEXT.toolEndDropped;
        }
      }
      finalInvocations = merged;
    } else if (input.toolInvocations !== undefined) {
      finalInvocations = merged;
    }

    const cleanInvocations = finalInvocations !== undefined ? (stripNulDeep(finalInvocations) as unknown[]) : undefined;

    const llm = prepareLlmCalls(input.llmCalls);
    const modelBackstop = (input.model === undefined || input.model === null || input.model === "") && llm.lastModel
      ? llm.lastModel
      : undefined;

    // Merge, never replace: start() and the callback path write their own keys here.
    const metadataPatch: Record<string, unknown> = {
      ...(input.citationReflection ? { citationReflection: input.citationReflection } : {}),
      ...(input.citationTokens ? { citationTokens: input.citationTokens.slice(0, 2000) } : {}),
      ...(llm.dropped > 0 ? { llmCallsDropped: llm.dropped } : {}),
      ...(errorDetail ? { errorDetail } : {}),
      ...(retryDetail ? { retryDetail } : {}),
    };
    const existingMetadata = existingRow?.metadata;
    const mergedMetadata = Object.keys(metadataPatch).length > 0
      ? {
          ...(existingMetadata && typeof existingMetadata === "object" && !Array.isArray(existingMetadata)
            ? (existingMetadata as Record<string, unknown>)
            : {}),
          ...metadataPatch,
        }
      : undefined;
    const completedAt = new Date();

    const updated = await tx.agentRun.updateMany({
      // A failure that is slower than the run's completed result doesn't replace it.
      where: { sessionId, ...(input.status === "completed" ? {} : { status: { not: "completed" } }) },
      data: {
        status: input.status,
        ...(mergedMetadata ? { metadata: mergedMetadata as Prisma.InputJsonValue } : {}),
        ...(input.result !== undefined ? { result: input.result } : {}),
        ...(errorClass !== undefined ? { error: errorClass } : {}),
        ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(modelBackstop ? { model: modelBackstop } : input.model !== undefined ? { model: input.model } : {}),
        ...(input.toolsUsed ? { toolsUsed: input.toolsUsed } : {}),
        ...(cleanInvocations !== undefined ? { toolInvocations: cleanInvocations as Prisma.InputJsonValue } : {}),
        ...(input.tokenUsage ? {
          tokensIn: input.tokenUsage.input ?? null,
          tokensOut: input.tokenUsage.output ?? null,
          tokensCacheRead: input.tokenUsage.cacheRead ?? null,
          tokensCacheWrite: input.tokenUsage.cacheWrite ?? null,
        } : {}),
        ...(input.judge ? {
          judgeBackend: input.judge.backend ?? null,
          judgeCalls: input.judge.calls ?? null,
          judgeFailed: input.judge.failed ?? null,
          compactionCalls: input.judge.compactionCalls ?? null,
        } : {}),
        ...(input.latency ? {
          totalMs: input.latency.totalMs ?? null,
          llmTotalMs: input.latency.llmTotalMs ?? null,
          llmDecodeMs: input.latency.llmDecodeMs ?? null,
          llmWaitMs: input.latency.llmWaitMs ?? null,
          llmTurns: input.latency.llmTurns ?? null,
          llmRetries: input.latency.llmRetries ?? null,
          ttftMs: input.latency.firstTurnTtftMs ?? null,
          tokensPerSec: input.latency.tokensPerSec ?? null,
          toolMs: input.latency.toolMs ?? null,
          lastRetryReason: retryClass,
        } : {}),
        ...(input.chatMessageId !== undefined ? { chatMessageId: input.chatMessageId } : {}),
        completedAt,
        currentToolLabel: null,
      },
    });
    const stats: PendingRunStats | null = existingRow && updated.count > 0
      ? {
          run: {
            id: existingRow.id,
            orgId: existingRow.orgId,
            userId: existingRow.userId,
            agentSlug: existingRow.agentSlug,
            completedAt,
            error: errorClass ?? null,
            model: modelBackstop ?? input.model ?? existingRow.model ?? null,
          },
          invocations: cleanInvocations ?? [],
          answer: input.result ?? null,
          llmCalls: llm.calls,
          toolsUsed: input.toolsUsed ?? existingRow.toolsUsed,
          citationOutcome: input.citationReflection?.outcome ?? null,
        }
      : null;
    log.info(`[agent-run] end session=${sessionId} status=${input.status}`, {
      event: "agent_run_end",
      sessionId,
      ...(existingRow?.userId ? { userId: existingRow.userId } : {}),
      ...(existingRow?.agentSlug ? { agentSlug: existingRow.agentSlug } : {}),
      ...(input.fastMode !== undefined ? { fastMode: input.fastMode === true } : {}),
      status: input.status,
      ...(errorClass ? { error: errorClass } : {}),
      toolsUsedCount: input.toolsUsed?.length ?? 0,
      totalMs: input.latency?.totalMs ?? null,
      llmTotalMs: input.latency?.llmTotalMs ?? null,
      toolMs: input.latency?.toolMs ?? null,
      llmTurns: input.latency?.llmTurns ?? null,
      llmRetries: input.latency?.llmRetries ?? null,
      ttftMs: input.latency?.firstTurnTtftMs ?? null,
      tokensIn: input.tokenUsage?.input ?? null,
      tokensOut: input.tokenUsage?.output ?? null,
    });
    log.info([
      "[metric]",
      "name=agent_run",
      "kind=count",
      "phase=end",
      `session=${sanitizeMetricValue(sessionId)}`,
      `status=${sanitizeMetricValue(input.status)}`,
      `fastMode=${input.fastMode === true}`,
    ].join(" "));
    return { updated, stats };
    });
    if (outcome.stats) recordRunStats(sessionId, outcome.stats);
    return outcome.updated;
  },

  rate: async (sessionId: string, userIds: string | string[], rating: "up" | "down", comment?: string | null) => {
    const where = { sessionId, ...userIdFilter(userIds) };
    return prisma.agentRun.updateMany({ where, data: { rating, ratingComment: await storedRatingComment(where, comment), ratedAt: new Date() } });
  },

  // Rate by the assistant ChatMessage the run produced. Preferred by the Spaces
  // ask-ai v2 surfaces: the assistant message id is known the instant a turn
  // completes (synced on the `done` frame), whereas the run's sessionId only
  // reaches the client via a later /messages refetch. Scoped by userId so a
  // caller can only rate their own run.
  rateByChatMessageId: async (
    chatMessageId: string,
    userIds: string | string[],
    rating: "up" | "down",
    comment?: string | null,
  ) => {
    const where = { chatMessageId, ...userIdFilter(userIds) };
    return prisma.agentRun.updateMany({ where, data: { rating, ratingComment: await storedRatingComment(where, comment), ratedAt: new Date() } });
  },

  appendToolInvocation: (sessionId: string, invocation: unknown): Promise<void> =>
    enqueueToolInvocation(sessionId, invocation),

  flushToolInvocations: (sessionId: string): Promise<void> => flushToolInvocations(sessionId),

  flushAllToolInvocations: (): Promise<void> => flushAllToolInvocations(),

  /** Accepts one id or the caller's alias pair (canonical + raw Spaces id);
   *  runs may be keyed by either (see getRequesterAliases). */
  listByUser: (userIds: string | string[], opts?: { status?: string; limit?: number; conversationId?: string; agentSlug?: string }) =>
    prisma.agentRun.findMany({
      where: {
        ...userIdFilter(userIds),
        ...(opts?.status ? { status: opts.status } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
        ...(opts?.agentSlug ? { agentSlug: opts.agentSlug } : {}),
      },
      orderBy: { startedAt: "desc" },
      take: opts?.limit ?? 50,
      select: {
        id: true,
        sessionId: true,
        userId: true,
        agentSlug: true,
        triggerSource: true,
        status: true,
        currentToolLabel: true,
        task: true,
        conversationId: true,
        scheduledJobId: true,
        channelId: true,
        projectId: true,
        projectName: true,
        result: true,
        error: true,
        toolsUsed: true,
        tokensIn: true,
        tokensOut: true,
        tokensCacheRead: true,
        tokensCacheWrite: true,
        totalMs: true,
        llmTotalMs: true,
        llmDecodeMs: true,
        llmWaitMs: true,
        llmTurns: true,
        llmRetries: true,
        ttftMs: true,
        tokensPerSec: true,
        toolMs: true,
        lastRetryReason: true,
        rating: true,
        ratingComment: true,
        ratedAt: true,
        startedAt: true,
        completedAt: true,
        chatMessageId: true,
        parentSessionId: true,
        parentAgentSlug: true,
        // Included because routes/agent-chat.ts and routes/runs.ts pair
        // assistant messages with their tool invocations from a listByUser
        // call. If a future caller needs the cheaper variant (no JSON blob),
        // add a `listByUserLight`-style projection rather than stripping it
        // here — stripping breaks message-to-tools mapping in the chat UI.
        toolInvocations: true,
      },
    }),

  /**
   * "All Runs" for a single agent: every user's runs of `agentSlug`, but
   * ACL-filtered — the requester's OWN runs are always shown, while OTHER
   * users' runs appear only when `usedUserToken=false` (a run that touched the
   * user's private OAuth/session data is never surfaced to elevated viewers).
   * Caller MUST gate this on admin or agent contributor access.
   */
  listAllForAgent: async (
    agentSlug: string,
    orgId: string,
    requesterIds: string | string[],
    opts?: { status?: string; limit?: number; conversationId?: string },
  ) => {
    const rows = await prisma.agentRun.findMany({
      where: {
        agentSlug,
        orgId,
        ...(opts?.status ? { status: opts.status } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
        OR: [
          userIdFilter(requesterIds), // your own runs, always (either id form)
          { usedUserToken: false }, // other users' runs only if no user-token usage
        ],
      },
      orderBy: { startedAt: "desc" },
      take: opts?.limit ?? 50,
      select: {
        id: true,
        sessionId: true,
        userId: true,
        agentSlug: true,
        triggerSource: true,
        status: true,
        currentToolLabel: true,
        task: true,
        conversationId: true,
        parentSessionId: true,
        parentAgentSlug: true,
        scheduledJobId: true,
        channelId: true,
        projectId: true,
        projectName: true,
        result: true,
        error: true,
        toolsUsed: true,
        tokensIn: true,
        tokensOut: true,
        tokensCacheRead: true,
        tokensCacheWrite: true,
        totalMs: true,
        llmTotalMs: true,
        llmDecodeMs: true,
        llmWaitMs: true,
        llmTurns: true,
        llmRetries: true,
        ttftMs: true,
        tokensPerSec: true,
        toolMs: true,
        lastRetryReason: true,
        rating: true,
        ratingComment: true,
        ratedAt: true,
        usedUserToken: true,
        provider: true,
        model: true,
        startedAt: true,
        completedAt: true,
        chatMessageId: true,
        toolInvocations: true,
      },
    });
    // Hydrate userName / userEmail so the admin "All Runs" view can show and
    // filter by who ran each one (a single batched query keyed by distinct
    // userIds). Truncated userId is unreadable; admins need real names.
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const users =
      userIds.length === 0
        ? []
        : await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, name: true },
          });
    const userMap = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => {
      const u = userMap.get(r.userId);
      return { ...r, userName: u?.name ?? null, userEmail: u?.email ?? null };
    });
  },

  /**
   * Mark a run as having used a user-scoped credential. Called when a run's
   * tool call uses the user's own connection (routes/mcp.ts /mcp/call),
   * so the admin "All Runs" ACL can hide it from other admins.
   */
  markUsedUserToken: (sessionId: string) =>
    prisma.agentRun.updateMany({
      where: { sessionId },
      data: { usedUserToken: true },
    }),

  /**
   * Conversation-keyed variant for the write-action approval paths
   * (flow-action), which executes a user-credential write at
   * APPROVAL time and only know conversationId + agentSlug (no sessionId — and
   * the executing `writeUserId` may differ from the run's asker, so the
   * queue-time mark can miss it). Marks the most recent run of the
   * conversation+agent (the one that queued the action). Over-marking is safe;
   * the only direction that matters is never UNDER-marking.
   */
  markUsedUserTokenByConversation: async (conversationId: string, agentSlug?: string) => {
    const run = await prisma.agentRun.findFirst({
      where: { conversationId, ...(agentSlug ? { agentSlug } : {}) },
      orderBy: { startedAt: "desc" },
      select: { sessionId: true },
    });
    if (run) {
      await prisma.agentRun.update({
        where: { sessionId: run.sessionId },
        data: { usedUserToken: true },
      });
    }
  },

  /**
   * All runs for a conversation, across users. Used by the admin view of the
   * chat-messages route — regular users get the user-scoped listByUser instead
   * (per-user ACL on shared conversation+agent sessions). Same projection as
   * listByUser so the assistant-message ↔ tool-invocation pairing still works.
   *
   * ACL: even an admin must NOT receive tool invocations from OTHER users' runs
   * that executed under a USER credential (usedUserToken) — identical rule to
   * the All Runs list (listAllForAgent). Without this, an admin opening a SHARED
   * conversation would see, via the tool-invocation pairing, the exact
   * user-token tool calls the All Runs ACL hides from the list. Your own runs
   * always; everyone else's only when no user token was used.
   */
  listByConversation: (conversationId: string, requesterIds: string | string[], opts?: { limit?: number }) =>
    prisma.agentRun.findMany({
      where: {
        conversationId,
        OR: [userIdFilter(requesterIds), { usedUserToken: false }],
      },
      orderBy: { startedAt: "desc" },
      take: opts?.limit ?? 50,
      select: {
        id: true,
        sessionId: true,
        userId: true,
        agentSlug: true,
        triggerSource: true,
        status: true,
        currentToolLabel: true,
        task: true,
        conversationId: true,
        scheduledJobId: true,
        channelId: true,
        projectId: true,
        projectName: true,
        result: true,
        error: true,
        toolsUsed: true,
        tokensIn: true,
        tokensOut: true,
        tokensCacheRead: true,
        tokensCacheWrite: true,
        totalMs: true,
        llmTotalMs: true,
        llmDecodeMs: true,
        llmWaitMs: true,
        llmTurns: true,
        llmRetries: true,
        ttftMs: true,
        tokensPerSec: true,
        toolMs: true,
        lastRetryReason: true,
        rating: true,
        ratingComment: true,
        ratedAt: true,
        startedAt: true,
        completedAt: true,
        chatMessageId: true,
        toolInvocations: true,
      },
    }),

  /**
   * Each row with `open`: the conversation and agent its stored texts open in (the browser's
   * `/:slug/chat/:convId/open`). A delegated run's are its parent's: the callee's refs live in
   * the parent's plane run. Rows are matched by `sessionId`; one query, two for delegated rows.
   */
  withOpenScope: async <T extends { sessionId?: string | null }>(rows: T[]): Promise<Array<T & { open: { conversationId: string | null; agentSlug: string } | null }>> => {
    const ids = [...new Set(rows.map((r) => r.sessionId).filter((id): id is string => !!id))];
    const select = { sessionId: true, conversationId: true, agentSlug: true, parentSessionId: true } as const;
    const runs = ids.length > 0 ? await prisma.agentRun.findMany({ where: { sessionId: { in: ids } }, select }) : [];
    const parentIds = [...new Set(runs.map((r) => r.parentSessionId).filter((id): id is string => !!id))];
    const parents = parentIds.length > 0 ? await prisma.agentRun.findMany({ where: { sessionId: { in: parentIds } }, select }) : [];
    const bySession = new Map([...runs, ...parents].map((r) => [r.sessionId, r]));
    return rows.map((row) => {
      const run = row.sessionId ? bySession.get(row.sessionId) : undefined;
      const scope = run?.parentSessionId ? bySession.get(run.parentSessionId) : run;
      return { ...row, open: scope ? { conversationId: scope.conversationId, agentSlug: scope.agentSlug } : null };
    });
  },

  findBySessionId: (sessionId: string) =>
    prisma.agentRun.findUnique({ where: { sessionId } }),

  findLatestByConversation: (conversationId: string, agentSlug?: string) =>
    prisma.agentRun.findFirst({
      where: { conversationId, ...(agentSlug ? { agentSlug } : {}) },
      orderBy: { startedAt: "desc" },
      select: {
        usedUserToken: true,
        sessionId: true,
        userId: true,
        agentSlug: true,
        status: true,
        provider: true,
        model: true,
        currentToolLabel: true,
        error: true,
        toolInvocations: true,
        startedAt: true,
        completedAt: true,
      },
    }),

  /**
   * Every RUNNING run for a conversation. `/stop` uses this to reconcile all
   * stale DB rows, not just the newest one.
   */
  listRunningByConversation: (conversationId: string) =>
    prisma.agentRun.findMany({
      where: { conversationId, status: "running" },
      orderBy: { startedAt: "desc" },
      select: { sessionId: true, userId: true, agentSlug: true, conversationId: true, status: true },
    }),

  /**
   * Minimal sessionId → (owner, usedUserToken) projection for a conversation.
   * Powers the debug-artifacts ACL: an admin viewing a SHARED conversation must
   * not see other users' user-token runs (their debug snapshots, tool I/O,
   * subagents), mirroring the All Runs list ACL. The route builds the set of
   * "hidden" sessionIds (usedUserToken && not the viewer's own) from this.
   */
  listSessionAclForConversation: (conversationId: string) =>
    prisma.agentRun.findMany({
      where: { conversationId },
      // triggerSource: an agent-owned run (lib/agent-owned-runs.ts) has no human
      // owner, so the cross-user tool-result redaction must not apply to it.
      select: { sessionId: true, userId: true, usedUserToken: true, triggerSource: true },
    }),

  /**
   * Cross-user run listing for a single agent. Powers the get-agent-runs
   * system tool — lets any agent ask "show me runs of pr-rules-miner this
   * week" without needing admin permissions. Joins to users for email +
   * name so the tool result is human-readable.
   *
   * Returns a lightweight projection on purpose — agent reasoning over a
   * run list rarely needs full task/result/toolInvocations payload; including
   * those would blow the LLM context for a popular agent with hundreds of
   * recent runs.
   */
  listByAgentSlug: async (
    slug: string,
    orgId: string,
    opts?: { since?: Date; limit?: number; status?: string },
  ) => {
    const rows = await prisma.agentRun.findMany({
      where: {
        orgId,
        agentSlug: slug,
        ...(opts?.status ? { status: opts.status } : {}),
        ...(opts?.since ? { startedAt: { gte: opts.since } } : {}),
      },
      select: {
        sessionId: true,
        userId: true,
        agentSlug: true,
        status: true,
        triggerSource: true,
        task: true,
        conversationId: true,
        parentSessionId: true,
        parentAgentSlug: true,
        channelId: true,
        toolsUsed: true,
        tokensIn: true,
        tokensOut: true,
        totalMs: true,
        rating: true,
        startedAt: true,
        completedAt: true,
      },
      orderBy: { startedAt: "desc" },
      take: opts?.limit ?? 50,
    });
    // Hydrate userEmail / userName so the tool consumer doesn't need a
    // second round-trip per row. Use a single batched query keyed by the
    // distinct userIds present.
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const users = userIds.length === 0
      ? []
      : await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true, name: true },
        });
    const userMap = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => {
      const u = userMap.get(r.userId);
      return {
        ...r,
        // Truncate task in the response — tools rarely need the full prompt,
        // and a 5KB task × 50 rows is 250KB of unnecessary token spend.
        task: r.task && r.task.length > 240 ? r.task.slice(0, 240) + "…" : r.task,
        userEmail: u?.email ?? null,
        userName: u?.name ?? null,
      };
    });
  },

  /**
   * Lightweight variant of listByUser for the v3 home page.
   *
   * The home page only needs the 6 fields below to compute:
   *   - calendar-day "runs started today"
   *   - top-3 agents by frequency (across whatever window the caller asked for)
   *   - the last run + the activity chart
   *   - the recent sessions list
   *
   * The full `agent_runs` row carries `toolInvocations` (JSON, often hundreds
   * of KB per row), `task` (full prompt text) and `result` (full assistant
   * reply). Selecting * for 200+ rows on every home page load was shipping
   * 10-40 MB to the browser for data that's never rendered. This method
   * exists so we never accidentally regress that.
   *
   * `since` filters by `startedAt >= since` — the home chart's 7-day window
   * is self-limiting by time, so callers usually don't need a row cap. We
   * still allow `limit` as a defensive ceiling for very long histories.
   */
  listByUserLight: (
    userIds: string | string[],
    // agentSlug/conversationId: the /runs/light route always accepted and
    // forwarded agentSlug, but this signature silently dropped it (spread into
    // an opts shape that never read it) — fixed 2026-07-17 alongside adding
    // conversationId for the MCP "other sessions in this thread" lookup.
    opts?: { since?: Date; limit?: number; status?: string; agentSlug?: string; conversationId?: string },
  ) =>
    prisma.agentRun.findMany({
      where: {
        // Accept the caller's alias pair (canonical + raw Spaces id) — runs
        // may be keyed by either (see getRequesterAliases).
        ...userIdFilter(userIds),
        ...(opts?.status ? { status: opts.status } : {}),
        ...(opts?.since ? { startedAt: { gte: opts.since } } : {}),
        ...(opts?.agentSlug ? { agentSlug: opts.agentSlug } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
      },
      select: {
        sessionId: true,
        agentSlug: true,
        status: true,
        triggerSource: true,
        startedAt: true,
        completedAt: true,
        // Small ID columns — kept here because the chart + insight strip
        // build chat-deep-links from them. Adding 2 short text columns
        // doesn't meaningfully change the payload size.
        conversationId: true,
        parentSessionId: true,
        parentAgentSlug: true,
        channelId: true,
      },
      orderBy: { startedAt: "desc" },
      take: opts?.limit ?? 500,
    }),

  /**
   * Paged + counted run listing behind GET /runs/paged. Serves BOTH the agent
   * Activity tab (scope=all + agentSlug) and the admin cross-agent Runs page
   * (scope=all, no agentSlug), plus every user's own history (scope=own).
   *
   * OFFSET rather than a keyset cursor on purpose: the product requirement is a
   * denominator ("1-50 of 1,284") and Prev as well as Next, neither of which a
   * forward-only cursor gives. With the (userId|orgId, startedAt) composites and
   * the route's mandatory bounded date window, LIMIT/OFFSET is an index-ordered
   * scan skipping k index tuples, not a sort — and the route caps offset at
   * 10000 so the deep-page cost stays bounded.
   *
   * `total` is a COUNT over the IDENTICAL where clause, issued in the same
   * Promise.all so it rides the same index range.
   */
  listPaged: async (f: RunListFilter, page: { limit: number; offset: number }) => {
    const where = buildRunListWhere(f);
    const [rows, total] = await Promise.all([
      prisma.agentRun.findMany({
        where,
        select: RUN_LIST_SELECT,
        // The `id` tiebreaker is mandatory, not cosmetic: startedAt has ms
        // resolution and batch-created runs genuinely tie, and OFFSET paging
        // over a non-deterministic order both skips and duplicates rows across
        // page boundaries.
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: page.limit,
        skip: page.offset,
      }),
      prisma.agentRun.count({ where }),
    ]);
    const capped = rows.map((r) => ({
      ...r,
      task: r.task.length <= RUN_LIST_TASK_CAP ? r.task : r.task.slice(0, RUN_LIST_TASK_CAP),
      userName: null as string | null,
      userEmail: null as string | null,
    }));
    // Only the elevated listing shows other people's runs, so only it needs
    // names. Under scope=own every row is the requester's own and the extra
    // round-trip would buy nothing.
    if (f.scope !== "all") return { rows: capped, total };
    const userIds = [...new Set(capped.map((r) => r.userId))];
    const users =
      userIds.length === 0
        ? []
        : await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, name: true },
          });
    const userMap = new Map(users.map((u) => [u.id, u]));
    return {
      rows: capped.map((r) => {
        const u = userMap.get(r.userId);
        return { ...r, userName: u?.name ?? null, userEmail: u?.email ?? null };
      }),
      total,
    };
  },

  /**
   * Facet counts for the filter dropdowns of the same listing, in ONE groupBy.
   *
   * The userId predicate is ALWAYS dropped, and agentSlug is dropped only for
   * callers whose grant already covers every agent: a facet list built from the
   * already-filtered set collapses to the single option the user just picked,
   * so the dropdown can never be changed again (same reasoning as the facet
   * comment in AdminPageV3). Everything else — the org predicate, the date
   * window, the status filter and the `usedUserToken` OR — is RETAINED, because
   * the facets carry exactly the same ACL as the rows: without the OR the user
   * dropdown becomes an org directory leak, listing names and emails of people
   * whose every run is token-hidden.
   */
  listPagedFacets: async (f: RunListFilter) => {
    // agentSlug may only be dropped when the caller could have asked for the
    // cross-agent listing anyway — an org admin, or scope=own where the where
    // clause is pinned to the requester's own rows. An agent OWNER/CONTRIBUTOR
    // reaches scope=all through the R2 gate with a grant that covers exactly
    // ONE agent; dropping their agentSlug turns the facets into an org-wide
    // user roster (name + email + run count of everyone in the org) plus the
    // org's full agent inventory. It also makes the dropdown lie, offering
    // users whose runs of THIS agent number zero.
    const dropAgentSlug = f.admin === true || f.scope === "own";
    // Destructured rather than spread-with-undefined: exactOptionalPropertyTypes
    // rejects `{ ...f, agentSlug: undefined }` against `agentSlug?: string`.
    const { agentSlug: droppedAgentSlug, userIds: _droppedUserIds, ...rest } = f;
    const unfaceted: RunListFilter = dropAgentSlug
      ? rest
      : { ...rest, ...(droppedAgentSlug ? { agentSlug: droppedAgentSlug } : {}) };
    const grouped = await prisma.agentRun.groupBy({
      by: ["agentSlug", "userId"],
      where: buildRunListWhere(unfaceted),
      _count: { _all: true },
    });
    const agentCounts = new Map<string, number>();
    const userCounts = new Map<string, number>();
    for (const g of grouped) {
      agentCounts.set(g.agentSlug, (agentCounts.get(g.agentSlug) ?? 0) + g._count._all);
      userCounts.set(g.userId, (userCounts.get(g.userId) ?? 0) + g._count._all);
    }
    const agents = [...agentCounts.entries()]
      .map(([agentSlug, count]) => ({ agentSlug, count }))
      .sort((a, b) => b.count - a.count || a.agentSlug.localeCompare(b.agentSlug));
    const users: Array<{ userId: string; name: string | null; email: string | null; count: number }> = [];
    // scope=own has exactly one possible user (the requester); shipping a roster
    // to a caller who passed no elevation check is the leak R5 exists to stop.
    if (f.scope !== "all") return { agents, users };
    const userIds = [...userCounts.keys()];
    const hydrated =
      userIds.length === 0
        ? []
        : await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, name: true },
          });
    const userMap = new Map(hydrated.map((u) => [u.id, u]));
    for (const [userId, count] of userCounts) {
      const u = userMap.get(userId);
      users.push({ userId, name: u?.name ?? null, email: u?.email ?? null, count });
    }
    users.sort((a, b) => b.count - a.count || (a.name ?? a.userId).localeCompare(b.name ?? b.userId));
    return { agents, users };
  },

  /**
   * Aggregate rating stats per agent within a window. Null cutoff = all time.
   * Returns totalRuns, ratedCount, upCount, downCount per agentSlug, sorted by downCount DESC.
   */
  ratingStatsByAgent: async (cutoff: Date | null, orgId?: string) => {
    const where = {
      ...(cutoff ? { startedAt: { gte: cutoff } } : {}),
      ...(orgId ? { orgId } : {}),
    };
    const rows = await prisma.agentRun.groupBy({
      by: ["agentSlug", "rating"],
      where,
      _count: { _all: true },
    });
    const map = new Map<string, { agentSlug: string; totalRuns: number; upCount: number; downCount: number; ratedCount: number }>();
    for (const r of rows) {
      const entry = map.get(r.agentSlug) ?? { agentSlug: r.agentSlug, totalRuns: 0, upCount: 0, downCount: 0, ratedCount: 0 };
      entry.totalRuns += r._count._all;
      if (r.rating === "up") { entry.upCount += r._count._all; entry.ratedCount += r._count._all; }
      if (r.rating === "down") { entry.downCount += r._count._all; entry.ratedCount += r._count._all; }
      map.set(r.agentSlug, entry);
    }
    return [...map.values()]
      .map((e) => ({ ...e, negativeRate: e.ratedCount > 0 ? e.downCount / e.ratedCount : 0 }))
      .sort((a, b) => b.downCount - a.downCount || b.ratedCount - a.ratedCount);
  },

  /**
   * Aggregate usage stats per agent within a window. Null cutoff = all time.
   * Sums tokensIn, tokensOut, tokensCacheRead, tokensCacheWrite and counts
   * total runs per agentSlug. Sorted by tokensIn+tokensOut descending so
   * heaviest consumers float to the top.
   */
  usageStatsByAgent: async (cutoff: Date | null) => {
    const where = cutoff ? { startedAt: { gte: cutoff } } : {};
    const rows = await prisma.agentRun.groupBy({
      by: ["agentSlug"],
      where,
      _count: { _all: true },
      _sum: {
        tokensIn: true,
        tokensOut: true,
        tokensCacheRead: true,
        tokensCacheWrite: true,
      },
    });
    return rows
      .map((r) => ({
        agentSlug: r.agentSlug,
        runs: r._count._all,
        tokensIn: r._sum.tokensIn ?? 0,
        tokensOut: r._sum.tokensOut ?? 0,
        tokensCacheRead: r._sum.tokensCacheRead ?? 0,
        tokensCacheWrite: r._sum.tokensCacheWrite ?? 0,
      }))
      .sort((a, b) => (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut));
  },

  toolsUsedSince: async (agentSlug: string, orgId: string, since: Date, maxRuns: number): Promise<string[][]> => {
    const rows = await prisma.agentRun.findMany({
      where: { agentSlug, orgId, startedAt: { gte: since } },
      select: { toolsUsed: true },
      orderBy: { startedAt: "desc" },
      take: maxRuns,
    });
    return rows.map((r) => r.toolsUsed);
  },

  /** Same as toolsUsedSince across every agent in the org. */
  toolsUsedSinceInOrg: async (orgId: string, since: Date, maxRuns: number): Promise<string[][]> => {
    const rows = await prisma.agentRun.findMany({
      where: { orgId, startedAt: { gte: since } },
      select: { toolsUsed: true },
      orderBy: { startedAt: "desc" },
      take: maxRuns,
    });
    return rows.map((r) => r.toolsUsed);
  },

  /** High-level overview of `orgId`'s global agents, for dashboard header cards. */
  globalOverviewStats: async (cutoff: Date | null, orgId: string) => {
    type Row = {
      total_runs: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      cancelled_runs: bigint;
      running_runs: bigint;
      unique_users: bigint;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
      total_tokens_cached: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        COUNT(*)                        AS total_runs,
        COUNT(*) FILTER (WHERE status = 'completed')  AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')     AS failed_runs,
        COUNT(*) FILTER (WHERE status = 'cancelled')  AS cancelled_runs,
        COUNT(*) FILTER (WHERE status = 'running')    AS running_runs,
        COUNT(DISTINCT "userId")        AS unique_users,
        COALESCE(SUM("tokensIn"),  0)   AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)   AS total_tokens_out,
        -- cacheRead + cacheWrite: replayed/stored context. Real input volume
        -- is fresh + cached; tokensIn alone understates cache-heavy agents
        -- by ~10x (doctor-agent: 15.7M fresh vs 231M cacheRead per day).
        COALESCE(SUM("tokensCacheRead"), 0) + COALESCE(SUM("tokensCacheWrite"), 0) AS total_tokens_cached
      FROM agent_runs
      WHERE "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
        AND "agentSlug" IN (SELECT slug FROM agents WHERE scope = 'global' AND "orgId" = ${orgId} AND ${rawScope("Agent")})
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
    `;
    const r = rows[0]!;
    return {
      totalRuns: Number(r.total_runs),
      completedRuns: Number(r.completed_runs),
      failedRuns: Number(r.failed_runs),
      cancelledRuns: Number(r.cancelled_runs),
      runningRuns: Number(r.running_runs),
      uniqueUsers: Number(r.unique_users),
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
      totalTokensCached: Number(r.total_tokens_cached),
    };
  },

  /** Per-agent stats of `orgId`'s runs, sorted by total runs desc. */
  runStatsByAgent: async (cutoff: Date | null, orgId: string) => {
    type Row = {
      agent_slug: string;
      total_runs: bigint;
      unique_users: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      avg_duration_ms: number | null;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "agentSlug"                       AS agent_slug,
        COUNT(*)                          AS total_runs,
        COUNT(DISTINCT "userId")          AS unique_users,
        COUNT(*) FILTER (WHERE status = 'completed')   AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')      AS failed_runs,
        ROUND(AVG(
          EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000
        ) FILTER (WHERE "completedAt" IS NOT NULL))    AS avg_duration_ms,
        COALESCE(SUM("tokensIn"),  0)     AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)     AS total_tokens_out
      FROM agent_runs
      WHERE "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "agentSlug"
      ORDER BY total_runs DESC
    `;
    return rows.map((r) => ({
      agentSlug: r.agent_slug,
      totalRuns: Number(r.total_runs),
      uniqueUsers: Number(r.unique_users),
      completedRuns: Number(r.completed_runs),
      failedRuns: Number(r.failed_runs),
      avgDurationMs: r.avg_duration_ms != null ? Math.round(Number(r.avg_duration_ms)) : null,
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
    }));
  },

  /** Top N users by run count within window, including email. */
  topUsersByRuns: async (cutoff: Date | null, limit: number) => {
    type Row = {
      user_id: string;
      run_count: bigint;
      unique_agents: bigint;
      total_tokens: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "userId"                              AS user_id,
        COUNT(*)                              AS run_count,
        COUNT(DISTINCT "agentSlug")           AS unique_agents,
        COALESCE(SUM(COALESCE("tokensIn", 0) + COALESCE("tokensOut", 0)), 0) AS total_tokens
      FROM agent_runs
      WHERE ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "userId"
      ORDER BY run_count DESC
      LIMIT ${limit}
    `;
    const userIds = rows.map((r) => r.user_id);
    const users = userIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, name: true } })
      : [];
    const infoById = new Map(users.map((u) => [u.id, u] as const));
    return rows.map((r) => ({
      userId: r.user_id,
      email: infoById.get(r.user_id)?.email ?? null,
      name: infoById.get(r.user_id)?.name ?? null,
      runCount: Number(r.run_count),
      uniqueAgents: Number(r.unique_agents),
      totalTokens: Number(r.total_tokens),
    }));
  },

  /** Daily run counts + success/failure breakdown for time-series chart (zero-padded). */
  runTimeSeries: async (window: TimeWindow) => {
    type Row = {
      day: Date;
      total: bigint;
      completed: bigint;
      failed: bigint;
    };
    const startTs = window?.start ?? null;
    const endTs = window?.end ?? null;
    const rows = await prisma.$queryRaw<Row[]>`
      WITH bounds AS (
        SELECT
          COALESCE(${startTs}::timestamptz, (SELECT MIN("startedAt") FROM agent_runs WHERE ${rawScope("AgentRun")})) AS start_ts,
          COALESCE(${endTs}::timestamptz, NOW()) AS end_ts
      ),
      bucket_range AS (
        SELECT generate_series(
          DATE_TRUNC('day', (SELECT start_ts FROM bounds)),
          DATE_TRUNC('day', (SELECT end_ts   FROM bounds)),
          '1 day'
        ) AS day
      ),
      agg AS (
        SELECT
          DATE_TRUNC('day', "startedAt") AS day,
          COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE status = 'completed')::bigint AS completed,
          COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed
        FROM agent_runs
        WHERE ${rawScope("AgentRun")}
          AND "startedAt" >= (SELECT start_ts FROM bounds)
          AND "startedAt" <  (SELECT end_ts FROM bounds) + INTERVAL '1 day'
        GROUP BY 1
      )
      SELECT
        br.day AS day,
        COALESCE(agg.total,     0)::bigint AS total,
        COALESCE(agg.completed, 0)::bigint AS completed,
        COALESCE(agg.failed,    0)::bigint AS failed
      FROM bucket_range br
      LEFT JOIN agg USING (day)
      ORDER BY br.day ASC
    `;
    return rows.map((r) => ({
      day: formatDayIST(r.day),
      total: Number(r.total),
      completed: Number(r.completed),
      failed: Number(r.failed),
    }));
  },

  /** Run counts broken down by trigger source. */
  triggerSourceStats: async (cutoff: Date | null) => {
    type Row = { trigger_source: string; count: bigint };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT "triggerSource" AS trigger_source, COUNT(*) AS count
      FROM agent_runs
      WHERE ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "triggerSource"
      ORDER BY count DESC
    `;
    return rows.map((r) => ({ triggerSource: r.trigger_source, count: Number(r.count) }));
  },

  // ── User-scoped aggregates ──────────────────────────────────────────

  /** Overview stats scoped to a single user. */
  userOverviewStats: async (userId: string, cutoff: Date | null) => {
    type Row = {
      total_runs: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      cancelled_runs: bigint;
      running_runs: bigint;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        COUNT(*)                                              AS total_runs,
        COUNT(*) FILTER (WHERE status = 'completed')         AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')            AS failed_runs,
        COUNT(*) FILTER (WHERE status = 'cancelled')         AS cancelled_runs,
        COUNT(*) FILTER (WHERE status = 'running')           AS running_runs,
        COALESCE(SUM("tokensIn"),  0)                        AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)                        AS total_tokens_out
      FROM agent_runs
      WHERE "userId" = ${userId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
    `;
    const r = rows[0]!;
    return {
      totalRuns: Number(r.total_runs),
      completedRuns: Number(r.completed_runs),
      failedRuns: Number(r.failed_runs),
      cancelledRuns: Number(r.cancelled_runs),
      runningRuns: Number(r.running_runs),
      uniqueUsers: 1,
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
    };
  },

  /** Per-agent stats for a single user. */
  runStatsByAgentForUser: async (userId: string, cutoff: Date | null) => {
    type Row = {
      agent_slug: string;
      total_runs: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      avg_duration_ms: number | null;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
      last_run_at: Date | null;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "agentSlug"                       AS agent_slug,
        COUNT(*)                          AS total_runs,
        COUNT(*) FILTER (WHERE status = 'completed')   AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')      AS failed_runs,
        ROUND(AVG(
          EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000
        ) FILTER (WHERE "completedAt" IS NOT NULL))    AS avg_duration_ms,
        COALESCE(SUM("tokensIn"),  0)     AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)     AS total_tokens_out,
        MAX("startedAt")                  AS last_run_at
      FROM agent_runs
      WHERE "userId" = ${userId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "agentSlug"
      ORDER BY total_runs DESC
    `;
    return rows.map((r) => ({
      agentSlug: r.agent_slug,
      totalRuns: Number(r.total_runs),
      uniqueUsers: 1,
      completedRuns: Number(r.completed_runs),
      failedRuns: Number(r.failed_runs),
      avgDurationMs: r.avg_duration_ms != null ? Math.round(Number(r.avg_duration_ms)) : null,
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
      lastRunAt: r.last_run_at ? formatDayIST(r.last_run_at) : null,
    }));
  },

  /** Daily time-series for a single user (zero-padded). */
  runTimeSeriesForUser: async (userId: string, window: TimeWindow) => {
    type Row = { day: Date; total: bigint; completed: bigint; failed: bigint };
    const startTs = window?.start ?? null;
    const endTs = window?.end ?? null;
    const rows = await prisma.$queryRaw<Row[]>`
      WITH bounds AS (
        SELECT
          COALESCE(${startTs}::timestamptz, (SELECT MIN("startedAt") FROM agent_runs WHERE "userId" = ${userId} AND ${rawScope("AgentRun")})) AS start_ts,
          COALESCE(${endTs}::timestamptz, NOW()) AS end_ts
      ),
      bucket_range AS (
        SELECT generate_series(
          DATE_TRUNC('day', (SELECT start_ts FROM bounds)),
          DATE_TRUNC('day', (SELECT end_ts   FROM bounds)),
          '1 day'
        ) AS day
      ),
      agg AS (
        SELECT
          DATE_TRUNC('day', "startedAt") AS day,
          COUNT(*)::bigint AS total,
          COUNT(*) FILTER (WHERE status = 'completed')::bigint AS completed,
          COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed
        FROM agent_runs
        WHERE "userId" = ${userId}
          AND ${rawScope("AgentRun")}
          AND "startedAt" >= (SELECT start_ts FROM bounds)
          AND "startedAt" <  (SELECT end_ts FROM bounds) + INTERVAL '1 day'
        GROUP BY 1
      )
      SELECT
        br.day AS day,
        COALESCE(agg.total,     0)::bigint AS total,
        COALESCE(agg.completed, 0)::bigint AS completed,
        COALESCE(agg.failed,    0)::bigint AS failed
      FROM bucket_range br
      LEFT JOIN agg USING (day)
      ORDER BY br.day ASC
    `;
    return rows.map((r) => ({
      day: formatDayIST(r.day),
      total: Number(r.total),
      completed: Number(r.completed),
      failed: Number(r.failed),
    }));
  },

  /** Trigger-source breakdown for a single user. */
  triggerSourceStatsForUser: async (userId: string, cutoff: Date | null) => {
    type Row = { trigger_source: string; count: bigint };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT "triggerSource" AS trigger_source, COUNT(*) AS count
      FROM agent_runs
      WHERE "userId" = ${userId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "triggerSource"
      ORDER BY count DESC
    `;
    return rows.map((r) => ({ triggerSource: r.trigger_source, count: Number(r.count) }));
  },

  /** Rating stats per agent scoped to a single user. */
  ratingStatsByAgentForUser: async (userId: string, cutoff: Date | null) => {
    const where = {
      userId,
      ...(cutoff ? { startedAt: { gte: cutoff } } : {}),
    };
    const rows = await prisma.agentRun.groupBy({
      by: ["agentSlug", "rating"],
      where,
      _count: { _all: true },
    });
    const map = new Map<string, { agentSlug: string; totalRuns: number; upCount: number; downCount: number; ratedCount: number }>();
    for (const r of rows) {
      const entry = map.get(r.agentSlug) ?? { agentSlug: r.agentSlug, totalRuns: 0, upCount: 0, downCount: 0, ratedCount: 0 };
      entry.totalRuns += r._count._all;
      if (r.rating === "up") { entry.upCount += r._count._all; entry.ratedCount += r._count._all; }
      if (r.rating === "down") { entry.downCount += r._count._all; entry.ratedCount += r._count._all; }
      map.set(r.agentSlug, entry);
    }
    return [...map.values()]
      .map((e) => ({ ...e, negativeRate: e.ratedCount > 0 ? e.downCount / e.ratedCount : 0 }))
      .sort((a, b) => b.downCount - a.downCount || b.ratedCount - a.ratedCount);
  },

  /**
   * Top-N users with per-agent run breakdown for admin unified users table.
   * Returns top users by run count + per-user/per-agent group-by merged in JS.
   */
  userActivityBreakdown: async (cutoff: Date | null, limit: number, orgId: string) => {
    type UserRow = { user_id: string; run_count: bigint; unique_agents: bigint; total_tokens_in: bigint; total_tokens_out: bigint };
    const userRows = await prisma.$queryRaw<UserRow[]>`
      SELECT
        "userId"                              AS user_id,
        COUNT(*)                              AS run_count,
        COUNT(DISTINCT "agentSlug")           AS unique_agents,
        COALESCE(SUM("tokensIn"), 0)          AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)         AS total_tokens_out
      FROM agent_runs
      WHERE "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
        AND "agentSlug" IN (SELECT slug FROM agents WHERE scope = 'global' AND "orgId" = ${orgId} AND ${rawScope("Agent")})
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "userId"
      ORDER BY run_count DESC
      LIMIT ${limit}
    `;

    if (userRows.length === 0) return [];

    const topUserIds = userRows.map((r) => r.user_id);

    type PerAgentRow = {
      user_id: string;
      agent_slug: string;
      run_count: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      avg_duration_ms: number | null;
      tokens_in: bigint;
      tokens_out: bigint;
      last_run_at: Date | null;
    };
    const perAgentRows = await prisma.$queryRaw<PerAgentRow[]>`
      SELECT
        "userId"                        AS user_id,
        "agentSlug"                     AS agent_slug,
        COUNT(*)                        AS run_count,
        COUNT(*) FILTER (WHERE status = 'completed') AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')    AS failed_runs,
        ROUND(AVG(
          EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000
        ) FILTER (WHERE "completedAt" IS NOT NULL))  AS avg_duration_ms,
        COALESCE(SUM("tokensIn"),  0)   AS tokens_in,
        COALESCE(SUM("tokensOut"), 0)   AS tokens_out,
        MAX("startedAt")                AS last_run_at
      FROM agent_runs
      WHERE "userId" = ANY(${topUserIds}::text[])
        AND "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
        AND "agentSlug" IN (SELECT slug FROM agents WHERE scope = 'global' AND "orgId" = ${orgId} AND ${rawScope("Agent")})
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "userId", "agentSlug"
      ORDER BY run_count DESC
    `;

    const users = await prisma.user.findMany({
      where: { id: { in: topUserIds } },
      select: { id: true, email: true, name: true },
    });
    const infoById = new Map(users.map((u) => [u.id, u] as const));

    // Group perAgentRows by userId
    const perAgentByUser = new Map<string, typeof perAgentRows>();
    for (const r of perAgentRows) {
      const arr = perAgentByUser.get(r.user_id) ?? [];
      arr.push(r);
      perAgentByUser.set(r.user_id, arr);
    }

    return userRows.map((u) => ({
      userId: u.user_id,
      email: infoById.get(u.user_id)?.email ?? null,
      name: infoById.get(u.user_id)?.name ?? null,
      totalRuns: Number(u.run_count),
      uniqueAgents: Number(u.unique_agents),
      totalTokensIn: Number(u.total_tokens_in),
      totalTokensOut: Number(u.total_tokens_out),
      perAgent: (perAgentByUser.get(u.user_id) ?? []).sort((a, b) => Number(b.run_count) - Number(a.run_count)).map((a) => ({
        agentSlug: a.agent_slug,
        runCount: Number(a.run_count),
        completedRuns: Number(a.completed_runs),
        failedRuns: Number(a.failed_runs),
        avgDurationMs: a.avg_duration_ms != null ? Math.round(Number(a.avg_duration_ms)) : null,
        tokensIn: Number(a.tokens_in),
        tokensOut: Number(a.tokens_out),
        lastRunAt: a.last_run_at ? formatDayIST(a.last_run_at) : null,
      })),
    }));
  },

  // ── Project-scoped aggregates ──────────────────────────────────────────

  /**
   * Distinct projects seen in agent_runs (for the project picker /
   * aggregate donut). For each project we return the four metrics the
   * Projects-page donut can slice by:
   *
   *   • runCount       — volume distribution
   *   • totalTokens    — spend distribution  (in + out)
   *   • uniqueUsers    — adoption breadth
   *   • failedRuns     — risk / triage distribution
   *
   * All metrics respect the `cutoff` time window so the header's days
   * filter affects every lens consistently.
   *
   * Ordered by runCount DESC so slice color assignment is stable across
   * metric toggles (the same project keeps the same color regardless of
   * which value drives the slice sizes).
   */
  listProjectsForDashboard: async (cutoff: Date | null, orgId: string) => {
    type Row = {
      project_id: string;
      project_name: string | null;
      run_count: bigint;
      total_tokens: bigint;
      unique_users: bigint;
      failed_runs: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "projectId"                                                AS project_id,
        MAX("projectName")                                         AS project_name,
        COUNT(*)::bigint                                           AS run_count,
        (COALESCE(SUM("tokensIn"),  0) +
         COALESCE(SUM("tokensOut"), 0))::bigint                    AS total_tokens,
        COUNT(DISTINCT "userId")::bigint                           AS unique_users,
        (COUNT(*) FILTER (WHERE status = 'failed'))::bigint        AS failed_runs
      FROM agent_runs
      WHERE "projectId" IS NOT NULL
        AND "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "projectId"
      ORDER BY run_count DESC
    `;
    return rows.map((r) => ({
      projectId: r.project_id,
      projectName: r.project_name,
      runCount: Number(r.run_count),
      totalTokens: Number(r.total_tokens),
      uniqueUsers: Number(r.unique_users),
      failedRuns: Number(r.failed_runs),
    }));
  },

  /** Per-agent run stats filtered to a specific project. */
  projectAgentUsage: async (projectId: string, cutoff: Date | null, orgId: string) => {
    type Row = {
      agent_slug: string;
      total_runs: bigint;
      unique_users: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      avg_duration_ms: number | null;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
      last_run_at: Date | null;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "agentSlug"                        AS agent_slug,
        COUNT(*)                           AS total_runs,
        COUNT(DISTINCT "userId")           AS unique_users,
        COUNT(*) FILTER (WHERE status = 'completed')  AS completed_runs,
        COUNT(*) FILTER (WHERE status = 'failed')     AS failed_runs,
        ROUND(AVG(
          EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000
        ) FILTER (WHERE "completedAt" IS NOT NULL))   AS avg_duration_ms,
        COALESCE(SUM("tokensIn"),  0)      AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)      AS total_tokens_out,
        MAX("startedAt")                   AS last_run_at
      FROM agent_runs
      WHERE "projectId" = ${projectId}
        AND "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "agentSlug"
      ORDER BY total_runs DESC
    `;
    return rows.map((r) => ({
      agentSlug: r.agent_slug,
      totalRuns: Number(r.total_runs),
      uniqueUsers: Number(r.unique_users),
      completedRuns: Number(r.completed_runs),
      failedRuns: Number(r.failed_runs),
      avgDurationMs: r.avg_duration_ms != null ? Math.round(Number(r.avg_duration_ms)) : null,
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
      lastRunAt: r.last_run_at ? formatDayIST(r.last_run_at) : null,
    }));
  },

  /** Top-N users by run count within a specific project. */
  projectTopUsers: async (projectId: string, cutoff: Date | null, limit: number, orgId: string) => {
    type Row = {
      user_id: string;
      run_count: bigint;
      unique_agents: bigint;
      total_tokens_in: bigint;
      total_tokens_out: bigint;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        "userId"                              AS user_id,
        COUNT(*)                              AS run_count,
        COUNT(DISTINCT "agentSlug")           AS unique_agents,
        COALESCE(SUM("tokensIn"),  0)         AS total_tokens_in,
        COALESCE(SUM("tokensOut"), 0)         AS total_tokens_out
      FROM agent_runs
      WHERE "projectId" = ${projectId}
        AND "orgId" = ${orgId}
        AND ${rawScope("AgentRun")}
      ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      GROUP BY "userId"
      ORDER BY run_count DESC
      LIMIT ${limit}
    `;
    if (rows.length === 0) return [];
    const userIds = rows.map((r) => r.user_id);

    // Per-user per-agent breakdown within the project
    type PerAgentRow = {
      user_id: string;
      agent_slug: string;
      run_count: bigint;
      completed_runs: bigint;
      failed_runs: bigint;
      avg_duration_ms: number | null;
      tokens_in: bigint;
      tokens_out: bigint;
      last_run_at: Date | null;
    };
    const [users, perAgentRows, agentMeta] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, email: true, name: true },
      }),
      prisma.$queryRaw<PerAgentRow[]>`
        SELECT
          "userId"                        AS user_id,
          "agentSlug"                     AS agent_slug,
          COUNT(*)                        AS run_count,
          COUNT(*) FILTER (WHERE status = 'completed') AS completed_runs,
          COUNT(*) FILTER (WHERE status = 'failed')    AS failed_runs,
          ROUND(AVG(
            EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) * 1000
          ) FILTER (WHERE "completedAt" IS NOT NULL))  AS avg_duration_ms,
          COALESCE(SUM("tokensIn"),  0)   AS tokens_in,
          COALESCE(SUM("tokensOut"), 0)   AS tokens_out,
          MAX("startedAt")                AS last_run_at
        FROM agent_runs
        WHERE "projectId" = ${projectId}
          AND "orgId" = ${orgId}
          AND ${rawScope("AgentRun")}
          AND "userId" = ANY(${userIds}::text[])
        ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
        GROUP BY "userId", "agentSlug"
        ORDER BY run_count DESC
      `,
      prisma.agent.findMany({
        where: { orgId },
        select: { slug: true, name: true, scope: true, enabled: true, spacesAppId: true },
      }),
    ]);

    const infoById = new Map(users.map((u) => [u.id, u] as const));
    const metaBySlug = new Map(agentMeta.map((a) => [a.slug, a] as const));

    // Group per-agent rows by user
    const perAgentByUser = new Map<string, PerAgentRow[]>();
    for (const r of perAgentRows) {
      const arr = perAgentByUser.get(r.user_id) ?? [];
      arr.push(r);
      perAgentByUser.set(r.user_id, arr);
    }

    return rows.map((r) => ({
      userId: r.user_id,
      email: infoById.get(r.user_id)?.email ?? null,
      name: infoById.get(r.user_id)?.name ?? null,
      runCount: Number(r.run_count),
      uniqueAgents: Number(r.unique_agents),
      totalTokensIn: Number(r.total_tokens_in),
      totalTokensOut: Number(r.total_tokens_out),
      agents: (perAgentByUser.get(r.user_id) ?? []).map((a) => ({
        agentSlug: a.agent_slug,
        agentName: metaBySlug.get(a.agent_slug)?.name ?? a.agent_slug,
        agentScope: (metaBySlug.get(a.agent_slug)?.scope ?? null) as "global" | "personal" | null,
        agentEnabled: metaBySlug.get(a.agent_slug)?.enabled ?? null,
        agentRegistered: metaBySlug.get(a.agent_slug)?.spacesAppId != null,
        owned: false,
        runCount: Number(a.run_count),
        completedRuns: Number(a.completed_runs),
        failedRuns: Number(a.failed_runs),
        avgDurationMs: a.avg_duration_ms != null ? Math.round(Number(a.avg_duration_ms)) : null,
        lastRunAt: a.last_run_at ? formatDayIST(a.last_run_at) : null,
        totalTokens: Number(a.tokens_in) + Number(a.tokens_out),
      })),
    }));
  },

  /**
   * Skills used by agents that ran within a specific project.
   * Joins agent_runs -> agents -> agent_skills -> skills.
   */
  projectSubagentUsage: async (projectId: string, cutoff: Date | null, orgId: string) => {
    type Row = {
      subagent_name: string;
      agent_count: bigint;
      agent_names: string;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        subagent_name,
        COUNT(DISTINCT a.id)::bigint                       AS agent_count,
        STRING_AGG(DISTINCT a.name, ', ' ORDER BY a.name) AS agent_names
      FROM (
        SELECT DISTINCT "agentSlug"
        FROM agent_runs
        WHERE "projectId" = ${projectId}
          AND "orgId" = ${orgId}
          AND ${rawScope("AgentRun")}
        ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      ) AS ar
      JOIN agents a ON a.slug = ar."agentSlug" AND a."orgId" = ${orgId} AND ${rawScope("Agent", "a")},
        jsonb_array_elements_text(
          COALESCE(a.config->'tools'->'subagents', '[]'::jsonb)
        ) AS subagent_name
      WHERE a.config->'tools'->'subagents' IS NOT NULL
        AND jsonb_array_length(a.config->'tools'->'subagents') > 0
      GROUP BY subagent_name
      ORDER BY agent_count DESC, subagent_name ASC
    `;
    return rows.map((r) => ({
      subagentName: r.subagent_name,
      agentCount: Number(r.agent_count),
      agentNames: r.agent_names ? r.agent_names.split(", ") : [],
    }));
  },

  projectSkillUsage: async (projectId: string, cutoff: Date | null, orgId: string) => {
    type Row = {
      skill_id: string;
      skill_slug: string;
      skill_name: string;
      skill_source: string;
      agent_count: bigint;
      agent_names: string;
    };
    const rows = await prisma.$queryRaw<Row[]>`
      SELECT
        s.id                                               AS skill_id,
        s.slug                                             AS skill_slug,
        s.name                                             AS skill_name,
        s.source                                           AS skill_source,
        COUNT(DISTINCT a.id)::bigint                       AS agent_count,
        STRING_AGG(DISTINCT a.name, ', ' ORDER BY a.name) AS agent_names
      FROM (
        SELECT DISTINCT "agentSlug"
        FROM agent_runs
        WHERE "projectId" = ${projectId}
          AND "orgId" = ${orgId}
          AND ${rawScope("AgentRun")}
        ${cutoff ? Prisma.sql`AND "startedAt" >= ${cutoff}` : Prisma.empty}
      ) AS ar
      JOIN agents a ON a.slug = ar."agentSlug" AND a."orgId" = ${orgId} AND ${rawScope("Agent", "a")}
      JOIN agent_skills aks ON aks."agentId" = a.id
      JOIN skills s ON s.id = aks."skillId"
      WHERE ${rawScope("Skill", "s")} AND ${rawScope("AgentSkill", "aks")}
      GROUP BY s.id, s.slug, s.name, s.source
      ORDER BY agent_count DESC, s.name ASC
    `;
    return rows.map((r) => ({
      skillId: r.skill_id,
      skillSlug: r.skill_slug,
      skillName: r.skill_name,
      skillSource: r.skill_source,
      agentCount: Number(r.agent_count),
      agentNames: r.agent_names ? r.agent_names.split(", ") : [],
    }));
  },
};

/** One row of the paged listing — the light projection plus the userName /
 *  userEmail hydrated only under scope=all. Derived from the method so the
 *  select clause stays the single definition of the shape. */
export type AgentRunListRow = Awaited<ReturnType<typeof agentRunRepository.listPaged>>["rows"][number];
