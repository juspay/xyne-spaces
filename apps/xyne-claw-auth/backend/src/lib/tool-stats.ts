/**
 * Write-time tool summary for a finished run: its `agent_run_stats` row and one
 * `agent_run_tool_stats` row per tool it called. Runs after the run's own
 * transaction commits, so derived data never blocks or fails a run.
 *
 * Readers sum the duration buckets across rows, so every row must use the same
 * bucket edges and counter meanings; changing either means re-running the
 * backfill in force mode.
 *
 * `ci` (cited) only counts tokens in THIS run's own answer; a later turn
 * re-citing an earlier chunk is not seen at finalize.
 */

import { Prisma } from "@prisma/client";
import type { ToolFacts } from "xyne-claw-shared";
import { REF_MARKER_RE } from "xyne-claw-shared/text-refs";
import { fastSubagentCallRows, reviewSampleRows } from "./fast-subagent-ops.js";

/** Upper bounds in ms; a final overflow bucket is implied. */
export const DURATION_BUCKETS_MS = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000, 300000] as const;

/** Histogram slots: one per edge plus overflow. */
export const HISTOGRAM_SLOTS = DURATION_BUCKETS_MS.length + 1;

export interface ToolStat {
  /** tool name */
  t: string;
  /** calls */
  c: number;
  /** top-level calls (no parentToolCallId) */
  tl: number;
  /** errored calls (dropped ends excluded), including not-found */
  e: number;
  /** dropped tool_execution_end pushes */
  d: number;
  /** empty results */
  z: number;
  /** calls whose result carried a citation token */
  ce: number;
  /** citeable calls cited in this run's own answer */
  ci: number;
  /** summed durationMs */
  ms: number;
  /** max durationMs */
  mx: number;
  /** summed result bytes */
  b: number;
  /** repeat calls with identical args within this run */
  dup: number;
  /** errored calls followed by a later success of the same tool in this run */
  rec: number;
  /** errored calls whose result was "Tool X not found" (a palette miss, not a tool failure) */
  nf: number;
  /** duration histogram, DURATION_BUCKETS_MS + overflow */
  h: number[];
}

interface ToolErrorRow {
  tool: string;
  /** 1-based position in the run's toolInvocations array. */
  pos: number;
  errorClass: string;
  sample: string;
  notFound: boolean;
}

export interface RunToolSummary {
  stats: ToolStat[];
  totals: { calls: number; errors: number };
  errors: ToolErrorRow[];
}

const CLF_CAPTURE_RE = /\[clf-([^#\s[\]]+)#\d+\]/gi;
const DROPPED_END_RE = /^\(no result.*tool end event was not received\)$/;
const ORPHAN_MARKER = "interrupted (orphaned run)";

interface RawInvocation {
  toolName?: unknown;
  toolCallId?: unknown;
  parentToolCallId?: unknown;
  args?: unknown;
  result?: unknown;
  isError?: unknown;
  status?: unknown;
  durationMs?: unknown;
  /** The runtime's facts on the plain result (xyne-claw-shared ToolFacts): the only result-derived input. */
  facts?: Partial<ToolFacts>;
}

function bucketIndex(ms: number): number {
  for (let i = 0; i < DURATION_BUCKETS_MS.length; i++) {
    if (ms < DURATION_BUCKETS_MS[i]!) return i;
  }
  return DURATION_BUCKETS_MS.length;
}

/** A dropped end-event is a `running` row, or a swept row carrying the sentinel result with durationMs 0. */
function isDroppedEnd(inv: RawInvocation, result: string): boolean {
  return inv.status === "running" || DROPPED_END_RE.test(result);
}

/** Runtime-appended invocations the model never called (follow-up chips and their diagnostics). */
export function isSyntheticInvocation(inv: unknown): boolean {
  if (!inv || typeof inv !== "object") return false;
  const { toolName, args } = inv as RawInvocation;
  if (toolName === "internal-follow-up-diagnostics") return true;
  if (toolName === "ask-user-question" && args && typeof args === "object" && !Array.isArray(args)) {
    return (args as Record<string, unknown>)["purpose"] === "follow_up_suggestions";
  }
  return false;
}

/** toolCallIds the answer text cites. */
export function extractCitedToolCallIds(answerText: string | null | undefined): Set<string> {
  const ids = new Set<string>();
  if (typeof answerText !== "string" || !answerText.includes("clf-")) return ids;
  for (const m of answerText.matchAll(CLF_CAPTURE_RE)) {
    if (m[1]) ids.add(m[1]);
  }
  return ids;
}

/**
 * Summarise one run's invocations. Always returns a summary (empty for no or
 * malformed invocations): "recorded, no tools" must differ from "no stats row",
 * which coverage and the backfill key on.
 */
export function summarizeRun(invocations: unknown, answerText: string | null | undefined): RunToolSummary {
  if (!Array.isArray(invocations) || invocations.length === 0) return { stats: [], totals: { calls: 0, errors: 0 }, errors: [] };

  const citedIds = extractCitedToolCallIds(answerText);
  const byTool = new Map<string, ToolStat>();
  const errors: ToolErrorRow[] = [];
  const seenArgs = new Map<string, Set<string>>();
  const errorPositions = new Map<string, number[]>();
  const successPositions = new Map<string, number[]>();

  let pos = 0;
  for (const raw of invocations) {
    pos += 1;
    if (!raw || typeof raw !== "object" || isSyntheticInvocation(raw)) continue;
    const inv = raw as RawInvocation;
    const tool = typeof inv.toolName === "string" && inv.toolName !== "" ? inv.toolName : null;
    if (!tool) continue;

    const result = typeof inv.result === "string" ? inv.result : "";

    let stat = byTool.get(tool);
    if (!stat) {
      stat = {
        t: tool, c: 0, tl: 0, e: 0, d: 0, z: 0, ce: 0, ci: 0,
        ms: 0, mx: 0, b: 0, dup: 0, rec: 0, nf: 0,
        h: new Array<number>(HISTOGRAM_SLOTS).fill(0),
      };
      byTool.set(tool, stat);
    }

    stat.c += 1;
    if (inv.parentToolCallId === undefined || inv.parentToolCallId === null) stat.tl += 1;
    if (isDroppedEnd(inv, result)) {
      stat.d += 1;
      continue; // excluded from every latency/size/behaviour aggregate below
    }

    // Text-derived counters come from the runtime's facts only: a row without them adds none (G4).
    const facts = inv.facts && typeof inv.facts === "object" ? inv.facts : {};
    const isError = inv.isError === true;
    if (isError) {
      stat.e += 1;
      if (facts.notFound === true) stat.nf += 1;
      // The sample is the result's marker: the class is the runtime's closed set, never result text.
      if (typeof facts.errorClass === "string") errors.push({ tool, pos, errorClass: facts.errorClass, sample: result.match(REF_MARKER_RE)?.[0] ?? "", notFound: facts.notFound === true });
    }
    const positions = isError ? errorPositions : successPositions;
    positions.set(tool, [...(positions.get(tool) ?? []), pos]);

    if (facts.empty === true) stat.z += 1;
    if (typeof facts.chars === "number") stat.b += facts.chars;

    if (facts.citeable === true) {
      stat.ce += 1;
      if (typeof inv.toolCallId === "string" && citedIds.has(inv.toolCallId)) stat.ci += 1;
    }

    // Rounded: the read side casts the sums with `::bigint`, and one fractional value would abort every query over the window.
    if (typeof inv.durationMs === "number" && Number.isFinite(inv.durationMs) && inv.durationMs >= 0) {
      const ms = Math.round(inv.durationMs);
      stat.ms += ms;
      if (ms > stat.mx) stat.mx = ms;
      stat.h[bucketIndex(ms)]! += 1;
    }

    if (typeof facts.argsHash === "string") {
      let seen = seenArgs.get(tool);
      if (!seen) { seen = new Set(); seenArgs.set(tool, seen); }
      if (seen.has(facts.argsHash)) stat.dup += 1;
      else seen.add(facts.argsHash);
    }
  }

  // An errored call is recovered when the same tool later succeeds in the same run.
  for (const [tool, errs] of errorPositions) {
    const successes = successPositions.get(tool);
    const stat = byTool.get(tool);
    if (!successes || !stat) continue;
    const lastSuccess = successes[successes.length - 1]!;
    stat.rec = errs.filter((e) => e < lastSuccess).length;
  }

  const stats = [...byTool.values()];
  return {
    stats,
    totals: {
      calls: stats.reduce((n, s) => n + s.c, 0),
      errors: stats.reduce((n, s) => n + s.e, 0),
    },
    errors,
  };
}

/**
 * Estimate a percentile from summed duration histograms like Prometheus'
 * histogram_quantile: linear interpolation inside the bucket holding the rank,
 * bucket 0 starting at 0 ms. A rank in the overflow bucket has no upper edge,
 * so it is `{ ms: null, overflow: true }`.
 */
export function percentileFromBuckets(buckets: number[], p: number): { ms: number | null; overflow: boolean } {
  const counts = buckets.map((b) => (Number.isFinite(b) && b > 0 ? b : 0));
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return { ms: null, overflow: false };
  const rank = total * Math.min(Math.max(p, 0), 1);
  let below = 0;
  for (let i = 0; i < counts.length; i++) {
    const inBucket = counts[i]!;
    if (inBucket === 0) continue;
    if (below + inBucket >= rank) {
      if (i >= DURATION_BUCKETS_MS.length) return { ms: null, overflow: true };
      const lower = i === 0 ? 0 : DURATION_BUCKETS_MS[i - 1]!;
      const upper = DURATION_BUCKETS_MS[i]!;
      return { ms: Math.round(lower + ((upper - lower) * (rank - below)) / inBucket), overflow: false };
    }
    below += inBucket;
  }
  return { ms: null, overflow: true };
}

export interface RunStatsTarget {
  id: string;
  orgId: string;
  userId: string;
  agentSlug: string;
  completedAt: Date;
  error?: string | null;
  model?: string | null;
}

export interface RunStatsItem {
  run: RunStatsTarget;
  summary: RunToolSummary;
  /** Per-call model series; undefined keeps whatever the row holds, so a backfill never erases it. */
  llmCalls?: unknown[] | undefined;
  /** The run's toolsUsed; merged with the tools its invocations called into `toolNames`. */
  toolsUsed?: readonly string[] | null | undefined;
  /** Citation-reflection outcome; undefined or null keeps whatever the row holds. */
  citationOutcome?: string | null | undefined;
  invocations?: unknown[] | undefined;
}

/** Tools the run called plus its toolsUsed list; neither alone is complete. */
export function runToolNames(summary: RunToolSummary, toolsUsed: readonly string[] | null | undefined): string[] {
  const names = new Set(summary.stats.map((t) => t.t));
  for (const t of toolsUsed ?? []) if (typeof t === "string" && t !== "") names.add(t);
  return [...names].sort();
}

type ToolErrorClass = {
  class: string;
  count: number;
  /** The first sample of this class in the run. */
  sample: string;
  notFound: boolean;
};

/** A run's errored calls per tool, grouped by failure class in the order the run first hit each. */
export function errorClassesByTool(errors: readonly ToolErrorRow[]): Map<string, ToolErrorClass[]> {
  const byTool = new Map<string, Map<string, ToolErrorClass>>();
  for (const e of [...errors].sort((a, b) => a.pos - b.pos)) {
    let classes = byTool.get(e.tool);
    if (!classes) { classes = new Map(); byTool.set(e.tool, classes); }
    const hit = classes.get(e.errorClass);
    if (hit) {
      hit.count += 1;
      hit.notFound ||= e.notFound;
    } else {
      classes.set(e.errorClass, { class: e.errorClass, count: 1, sample: e.sample, notFound: e.notFound });
    }
  }
  return new Map([...byTool].map(([tool, classes]) => [tool, [...classes.values()]]));
}

const MAX_TOOL_NAME = 200;
const INT4_MAX = 2_147_483_647;
/** Counters are int4 columns: clamped, so one absurd value can never fail the write. */
const int4 = (n: number): number => (Number.isFinite(n) ? Math.min(Math.max(Math.round(n), 0), INT4_MAX) : 0);

/** The run's per-tool rows: plain columns from its summary, errors folded in by class. */
export function toolStatRows({ run, summary }: Pick<RunStatsItem, "run" | "summary">): Prisma.AgentRunToolStatsCreateManyInput[] {
  const classes = errorClassesByTool(summary.errors);
  return summary.stats.map((s) => ({
    runId: run.id,
    tool: s.t.slice(0, MAX_TOOL_NAME),
    orgId: run.orgId,
    userId: run.userId,
    agentSlug: run.agentSlug,
    completedAt: run.completedAt,
    calls: int4(s.c),
    topLevelCalls: int4(s.tl),
    errors: int4(s.e),
    recovered: int4(s.rec),
    notFound: int4(s.nf),
    dropped: int4(s.d),
    duplicates: int4(s.dup),
    empty: int4(s.z),
    citeable: int4(s.ce),
    cited: int4(s.ci),
    totalMs: int4(s.ms),
    maxMs: int4(s.mx),
    resultBytes: int4(s.b),
    durationBuckets: s.h.map(int4),
    errorClasses: classes.get(s.t) ?? Prisma.DbNull,
  }));
}

/**
 * Writes runs' `agent_run_stats` rows and their `agent_run_tool_stats` rows
 * inside the caller's transaction (finalize: one run; backfill: a batch).
 * Idempotent, and never goes backwards: the run row, and with it the tool rows,
 * only change when completedAt is not older than the stored one, since
 * finalizes of one session can land out of order. Orphan-closed runs keep no
 * rows: every metric excludes them.
 */
export async function persistRunStats(
  tx: Prisma.TransactionClient,
  items: readonly RunStatsItem[],
): Promise<{ statsRows: number; toolRows: number; errorCalls: number }> {
  const none = { statsRows: 0, toolRows: 0, errorCalls: 0 };
  if (items.length === 0) return none;
  const live = items.filter((i) => i.run.error !== ORPHAN_MARKER);
  const orphanIds = items.filter((i) => i.run.error === ORPHAN_MARKER).map((i) => i.run.id);

  // The tool rows go with the run row (foreign key, ON DELETE CASCADE).
  if (orphanIds.length > 0) await tx.agentRunStats.deleteMany({ where: { runId: { in: orphanIds } } });
  if (live.length === 0) return none;

  const rows = live.map(statsRow);
  const created = await tx.agentRunStats.createManyAndReturn({ data: rows, skipDuplicates: true, select: { runId: true } });
  const ids = new Set(created.map((r) => r.runId));
  for (const { runId, ...data } of rows) {
    if (ids.has(runId)) continue;
    const { count } = await tx.agentRunStats.updateMany({ where: { runId, completedAt: { lte: data.completedAt } }, data });
    if (count > 0) ids.add(runId);
  }
  if (ids.size === 0) return none;
  const written = live.filter((i) => ids.has(i.run.id));
  await tx.agentRunToolStats.deleteMany({ where: { runId: { in: [...ids] } } });

  const toolRows = written.flatMap(toolStatRows);
  if (toolRows.length > 0) await tx.agentRunToolStats.createMany({ data: toolRows });
  const withInvocations = written.filter((i) => Array.isArray(i.invocations));
  if (withInvocations.length > 0) {
    const runIds = withInvocations.map((i) => i.run.id);
    const callRows = withInvocations.flatMap((i) => fastSubagentCallRows(i.run, i.invocations));
    const reviewRows = withInvocations.flatMap((i) => reviewSampleRows(i.run, i.invocations));
    await tx.fastSubagentCall.deleteMany({ where: { runId: { in: runIds } } });
    if (callRows.length > 0) await tx.fastSubagentCall.createMany({ data: callRows, skipDuplicates: true });
    await tx.xorReviewSample.deleteMany({ where: { runId: { in: runIds }, verdict: null } });
    if (reviewRows.length > 0) await tx.xorReviewSample.createMany({ data: reviewRows });
  }
  return { statsRows: ids.size, toolRows: toolRows.length, errorCalls: written.reduce((n, i) => n + i.summary.errors.length, 0) };
}

/** Absent llm and citation fields keep what a stored row holds. */
function statsRow(i: RunStatsItem): Prisma.AgentRunStatsCreateManyInput {
  return {
    runId: i.run.id,
    orgId: i.run.orgId,
    userId: i.run.userId,
    agentSlug: i.run.agentSlug,
    completedAt: i.run.completedAt,
    toolCalls: int4(i.summary.totals.calls),
    toolErrors: int4(i.summary.totals.errors),
    toolNames: runToolNames(i.summary, i.toolsUsed).map((n) => n.slice(0, MAX_TOOL_NAME)),
    ...(Array.isArray(i.llmCalls) ? { llmCallCount: i.llmCalls.length, llmCalls: i.llmCalls as Prisma.InputJsonValue } : {}),
    ...(typeof i.citationOutcome === "string" && i.citationOutcome !== "" ? { citationOutcome: i.citationOutcome } : {}),
  };
}
