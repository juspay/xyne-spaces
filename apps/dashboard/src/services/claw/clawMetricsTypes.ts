export type ClawMetricsDays = 1 | 7 | 30;
export type AdminOrgScope = 'org' | 'all';

export interface SlowSessionToolRow {
  tool: string;
  ms: number;
  calls: number;
  isError: boolean;
}

export interface SlowSession {
  sessionId: string;
  agentSlug: string;
  totalMs: number | null;
  llmTotalMs: number | null;
  toolMs: number | null;
  completedAt: string;
  task: string | null;
  topTools: SlowSessionToolRow[];
}

export interface GlobalMetricsDayBucket {
  day: string;
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  p50TotalMs: number | null;
  p95TotalMs: number | null;
  avgLlmMs: number | null;
  avgToolMs: number | null;
  errorRate: number;
}

export interface GlobalMetricsAgentRow {
  agentSlug: string;
  orgId?: string | null;
  orgName?: string | null;
  runs: number;
  p50TotalMs: number | null;
  p95TotalMs: number | null;
  avgLlmMs: number | null;
  avgToolMs: number | null;
  errorRate: number;
}

export interface GlobalMetricsProviderRow {
  provider: string;
  model: string | null;
  runs: number;
  p50LlmMs: number | null;
  p95LlmMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTokensPerSec: number | null;
  errorRate: number;
}

export interface MetricsTotals {
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  p50TotalMs: number | null;
  p95TotalMs: number | null;
  avgLlmMs: number | null;
  avgToolMs: number | null;
  errorRate: number;
}

export interface MetricsDelta {
  runs: number;
  p50TotalMs: number | null;
  p95TotalMs: number | null;
  errorRate: number;
}

export interface GlobalMetrics {
  days: number;
  windowStart: string;
  windowEnd: string;
  totals: MetricsTotals;
  delta: MetricsDelta;
  perDay: GlobalMetricsDayBucket[];
  topAgents: GlobalMetricsAgentRow[];
  byProvider: GlobalMetricsProviderRow[];
  slowSessions: SlowSession[];
}

export interface SentimentComment {
  sessionId: string;
  rating: 'up' | 'down';
  comment: string;
  completedAt: string;
}

export interface AgentSentiment {
  totalRuns: number;
  ratingUp: number;
  ratingDown: number;
  ratingTotal: number;
  ratingRatio: number | null;
  cancelledRate: number;
  failedRate: number;
  retriedRate: number;
  apologeticRate: number;
  recentComments: SentimentComment[];
}

export interface ToolLatencyRow {
  tool: string;
  calls: number;
  errors: number;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  totalMs: number;
}

export interface AgentMetrics {
  agentSlug: string;
  days: number;
  windowStart: string;
  windowEnd: string;
  totals: MetricsTotals & {
    avgTurns: number | null;
    avgTokensPerSec: number | null;
  };
  delta: MetricsDelta;
  perDay: GlobalMetricsDayBucket[];
  slowSessions: SlowSession[];
  toolLatency: ToolLatencyRow[];
  sentiment: AgentSentiment;
}

interface PctBlock {
  n: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

/** One window of GET /metrics/summary. */
export interface SummaryFigures {
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  successRate: number | null;
  wall: PctBlock;
  tokens: {
    n: number;
    promptPerRun: number | null;
    outputPerRun: number | null;
    cacheHitRate: number | null;
  };
  tools: {
    runsSummarised: number;
    calls: number;
    errors: number;
    errorRate: number | null;
  };
}

export interface MetricsSummary {
  current: SummaryFigures;
  previous: SummaryFigures | null;
}

export type DrillKind = 'failed' | 'slow';

export interface MetricSessionRow {
  sessionId: string;
  agentSlug: string;
  userName: string | null;
  status: string;
  task: string | null;
  completedAt: string | null;
  totalMs: number | null;
  /** Ran on the owner's personal credentials: task and error are withheld. */
  restricted: boolean;
  error?: string | null;
}

export interface MetricSessionsPage {
  rows: MetricSessionRow[];
  page: { nextCursor: string | null; hasMore: boolean };
  total: { value: number; capped: boolean } | null;
}
