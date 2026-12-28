import { prisma } from "../../db.js";
import { adminRunOf } from "./admin-run.js";
import { createLogger } from "../../logger.js";
import { classify, type Cause } from "../../lib/run-error-class.js";

const log = createLogger("agent-diagnostics");

const ORPHANED = "interrupted (orphaned run)";
const STUCK_MS = 3 * 3_600_000;
const PAGE = 20;

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const lower = sorted[Math.floor(position)]!;
  const upper = sorted[Math.ceil(position)]!;
  return Math.round(lower + (upper - lower) * (position - Math.floor(position)));
}

const pct = (n: number, d: number): number => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const nums = (v: Array<number | null | undefined>): number[] => v.filter((x): x is number => typeof x === "number" && Number.isFinite(x));

function top<T extends string>(values: Array<T | null | undefined>, n: number): Array<{ value: T; count: number }> {
  const m = new Map<T, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }));
}

export interface DiagRun {
  sessionId: string;
  status: string;
  provider: string | null;
  model: string | null;
  triggerSource: string;
  startedAt: Date;
  completedAt: Date | null;
  totalMs: number | null;
  llmTotalMs: number | null;
  toolMs: number | null;
  llmTurns: number | null;
  llmRetries: number | null;
  lastRetryReason: string | null;
  error: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensCacheRead: number | null;
  rating: string | null;
  toolsUsed: string[];
  parentSessionId: string | null;
}

export interface ToolAgg {
  calls: number;
  errors: number;
  durations: number[];
  kinds: Map<string, { count: number; hint: string }>;
}

export function accumulateInvocations(into: Map<string, ToolAgg>, invocations: unknown): void {
  if (!Array.isArray(invocations)) return;
  for (const inv of invocations) {
    if (!inv || typeof inv !== "object") continue;
    const o = inv as Record<string, unknown>;
    const name = typeof o["toolName"] === "string" ? o["toolName"] : typeof o["name"] === "string" ? o["name"] : null;
    if (!name) continue;
    const t: ToolAgg = into.get(name) ?? { calls: 0, errors: 0, durations: [], kinds: new Map() };
    t.calls += 1;
    if (typeof o["durationMs"] === "number" && Number.isFinite(o["durationMs"])) t.durations.push(o["durationMs"] as number);
    if (o["isError"] === true) {
      t.errors += 1;
      // The runtime's closed-set class (facts); a legacy row's result text otherwise.
      const errorClass = (o["facts"] as { errorClass?: unknown } | undefined)?.errorClass;
      const raw = typeof errorClass === "string" ? errorClass : typeof o["result"] === "string" ? o["result"] : JSON.stringify(o["result"] ?? "");
      const text = `${name} ${raw}`;
      const c = classify(text);
      // Classified only: the tool result text is the run's person's, so no sample leaves this function.
      const k = t.kinds.get(c.category) ?? { count: 0, hint: c.hint };
      k.count += 1;
      t.kinds.set(c.category, k);
    }
    into.set(name, t);
  }
}

export function buildAgentDiagnostics(input: {
  agentSlug: string;
  days: number;
  now: Date;
  runs: DiagRun[];
  tools: Map<string, ToolAgg>;
  sampledRuns: number;
}): Record<string, unknown> {
  const runs = input.runs.filter((r) => r.error !== ORPHANED);
  const completed = runs.filter((r) => r.status === "completed" && r.completedAt);
  const dur = (r: DiagRun) => (r.completedAt ? r.completedAt.getTime() - r.startedAt.getTime() : null);
  const durations = nums(completed.map(dur));
  const telemetered = completed.filter((r) => r.totalMs != null);
  const totalTel = telemetered.reduce((a, r) => a + (r.totalMs ?? 0), 0);
  const llm = telemetered.reduce((a, r) => a + (r.llmTotalMs ?? 0), 0);
  const tool = telemetered.reduce((a, r) => a + (r.toolMs ?? 0), 0);
  const failedOrCancelled = runs.filter((r) => (r.status === "failed" || r.status === "cancelled") && r.error);
  const errGroups = new Map<string, { count: number; cause: Cause; sessions: string[] }>();
  for (const r of failedOrCancelled) {
    const g = errGroups.get(r.error!) ?? { count: 0, cause: classify(r.error!), sessions: [] };
    g.count += 1;
    if (g.sessions.length < 3) g.sessions.push(r.sessionId);
    errGroups.set(r.error!, g);
  }
  const toolRows = [...input.tools].map(([name, t]) => ({
    tool: name,
    calls: t.calls,
    errors: t.errors,
    errorPct: pct(t.errors, t.calls),
    p50Ms: percentile(t.durations, 0.5),
    p95Ms: percentile(t.durations, 0.95),
    errorKinds: [...t.kinds].sort((a, b) => b[1].count - a[1].count).map(([category, k]) => ({ category, count: k.count, hint: k.hint })),
  }));
  const causeTotals = new Map<string, number>();
  for (const g of errGroups.values()) causeTotals.set(g.cause.category, (causeTotals.get(g.cause.category) ?? 0) + g.count);
  for (const t of toolRows) for (const k of t.errorKinds) causeTotals.set(`tool:${k.category}`, (causeTotals.get(`tool:${k.category}`) ?? 0) + k.count);
  const toolCalls = toolRows.reduce((a, t) => a + t.calls, 0);
  const describe = (r: DiagRun) => ({
    sessionId: r.sessionId,
    status: r.status,
    trigger: r.triggerSource,
    seconds: dur(r) === null ? null : Math.round(dur(r)! / 1000),
    turns: r.llmTurns,
    toolsUsed: r.toolsUsed.length,
    tokensIn: r.tokensIn,
    startedAt: r.startedAt.toISOString(),
  });
  return {
    agentSlug: input.agentSlug,
    windowDays: input.days,
    runs: {
      total: runs.length,
      completed: completed.length,
      failed: runs.filter((r) => r.status === "failed").length,
      cancelled: runs.filter((r) => r.status === "cancelled").length,
      stuckRunning: runs.filter((r) => r.status === "running" && input.now.getTime() - r.startedAt.getTime() > STUCK_MS).length,
      asSubagent: runs.filter((r) => r.parentSessionId).length,
      byTrigger: top(runs.map((r) => r.triggerSource), 5),
      providers: top(runs.map((r) => `${r.provider ?? "unknown"}/${r.model ?? "unknown"}`), 5),
    },
    latency: {
      p50S: durations.length ? Math.round(percentile(durations, 0.5)! / 1000) : null,
      p95S: durations.length ? Math.round(percentile(durations, 0.95)! / 1000) : null,
      maxS: durations.length ? Math.round(Math.max(...durations) / 1000) : null,
      missingTimingPct: pct(completed.length - telemetered.length, completed.length),
      llmPct: pct(llm, totalTel),
      toolPct: pct(tool, totalTel),
      otherPct: totalTel > 0 ? Math.max(0, Math.round((100 - pct(llm, totalTel) - pct(tool, totalTel)) * 10) / 10) : null,
    },
    effort: {
      turnsP50: percentile(nums(completed.map((r) => r.llmTurns)), 0.5),
      turnsP95: percentile(nums(completed.map((r) => r.llmTurns)), 0.95),
      tokensInP50: percentile(nums(completed.map((r) => r.tokensIn)), 0.5),
      tokensInP95: percentile(nums(completed.map((r) => r.tokensIn)), 0.95),
      tokensOutP50: percentile(nums(completed.map((r) => r.tokensOut)), 0.5),
      cacheReadPct: pct(completed.reduce((a, r) => a + (r.tokensCacheRead ?? 0), 0), completed.reduce((a, r) => a + (r.tokensCacheRead ?? 0) + (r.tokensIn ?? 0), 0)),
      toolCallsPerRun: input.sampledRuns ? Math.round((toolCalls / input.sampledRuns) * 10) / 10 : null,
      llmRetries: runs.reduce((a, r) => a + (r.llmRetries ?? 0), 0),
      retryReasons: top(runs.map((r) => r.lastRetryReason), 4),
    },
    runErrors: [...errGroups].sort((a, b) => b[1].count - a[1].count).slice(0, 10).map(([message, g]) => ({ message, count: g.count, category: g.cause.category, hint: g.cause.hint, exampleSessions: g.sessions })),
    tools: {
      sampledRuns: input.sampledRuns,
      failing: toolRows.filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors).slice(0, 10),
      slowest: toolRows.filter((t) => t.calls >= 3 && t.p95Ms !== null).sort((a, b) => (b.p95Ms ?? 0) - (a.p95Ms ?? 0)).slice(0, 5).map(({ errorKinds: _k, ...t }) => t),
      mostUsed: toolRows.sort((a, b) => b.calls - a.calls).slice(0, 8).map((t) => ({ tool: t.tool, calls: t.calls, errorPct: t.errorPct })),
    },
    causeTotals: [...causeTotals].sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count })),
    ratings: {
      up: runs.filter((r) => r.rating === "up").length,
      down: runs.filter((r) => r.rating === "down").length,
    },
    slowestSessions: [...completed].sort((a, b) => (dur(b) ?? 0) - (dur(a) ?? 0)).slice(0, 3).map(describe),
    heaviestContextSessions: [...completed].sort((a, b) => (b.tokensIn ?? 0) - (a.tokensIn ?? 0)).slice(0, 3).map(describe),
    notes: [
      "Tool statistics come from the most recent sampledRuns runs (toolInvocations); run statistics cover the whole window.",
      "category/hint are heuristic classifications of the error text — confirm with one example session before acting.",
      "missingTimingPct = completed runs with no recorded timing; their time cannot be split into LLM/tool.",
    ],
  };
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Math.trunc(Number(raw));
  return Number.isFinite(n) && raw !== undefined && raw !== null && raw !== "" ? Math.min(Math.max(n, min), max) : fallback;
}

export async function handleGetAgentDiagnostics(
  params: Record<string, unknown>,
  contextOrgId?: string,
  requestingUserId?: string,
): Promise<string> {
  if (!contextOrgId) return JSON.stringify({ error: "contextOrgId is required" });
  // The org's runs, not just the admin's own: orgView opens them for this run (acl/policies/agent-run.ts).
  if (!requestingUserId || !(await adminRunOf(contextOrgId))) {
    log.warn(`[agent-diagnostics] refused non-admin requester=${requestingUserId ?? "none"} orgId=${contextOrgId}`);
    return JSON.stringify({ error: "get_agent_diagnostics is restricted to agent admins of this org." });
  }
  const agentSlug = String(params["agentSlug"] ?? "").trim();
  if (!agentSlug) return JSON.stringify({ error: "`agentSlug` is required" });
  const agent = await prisma.agent.findUnique({ where: { orgId_slug: { orgId: contextOrgId, slug: agentSlug } }, select: { slug: true } });
  if (!agent) return JSON.stringify({ error: `No agent with slug "${agentSlug}"` });

  const days = clampInt(params["days"], 7, 1, 30);
  const sampleRuns = clampInt(params["sampleRuns"], 60, 10, 150);
  const now = new Date();
  const since = new Date(now.getTime() - days * 86_400_000);
  const where = { orgId: contextOrgId, agentSlug, startedAt: { gte: since } };

  const runs = await prisma.agentRun.findMany({
    where,
    select: {
      sessionId: true, status: true, provider: true, model: true, triggerSource: true, startedAt: true, completedAt: true,
      totalMs: true, llmTotalMs: true, toolMs: true, llmTurns: true, llmRetries: true, lastRetryReason: true, error: true,
      tokensIn: true, tokensOut: true, tokensCacheRead: true, rating: true, toolsUsed: true, parentSessionId: true,
    },
  });

  const tools = new Map<string, ToolAgg>();
  let sampled = 0;
  let cursor: string | undefined;
  while (sampled < sampleRuns) {
    const page = await prisma.agentRun.findMany({
      where,
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: Math.min(PAGE, sampleRuns - sampled),
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, toolInvocations: true },
    });
    for (const r of page) accumulateInvocations(tools, r.toolInvocations);
    sampled += page.length;
    if (page.length < PAGE) break;
    cursor = page[page.length - 1]!.id;
  }

  return JSON.stringify(
    buildAgentDiagnostics({
      agentSlug,
      days,
      now,
      runs: runs.map((r) => ({ ...r, error: r.error?.slice(0, 600) ?? null, lastRetryReason: r.lastRetryReason?.slice(0, 300) ?? null, toolsUsed: r.toolsUsed ?? [] })),
      tools,
      sampledRuns: sampled,
    }),
  );
}
