import type { Agent } from './clawAuthAgentTypes';
import { clawApiRequest, clawRequest, openClawTexts } from './clawRequest';
import type {
  AdminOrgScope,
  AgentMetrics,
  ClawMetricsDays,
  DrillKind,
  GlobalMetrics,
  MetricSessionsPage,
  MetricsSummary,
} from './clawMetricsTypes';

const USER_ID_HEADER = 'x-user-id';

const metricsParams = (days: ClawMetricsDays, orgScope?: AdminOrgScope): string => {
  const params = new URLSearchParams({ days: String(days) });
  if (orgScope === 'all') params.set('orgScope', 'all');
  return params.toString();
};

export function fetchGlobalMetrics(
  userId: string,
  days: ClawMetricsDays,
  orgScope?: AdminOrgScope,
): Promise<GlobalMetrics> {
  return clawRequest(`/api/v1/metrics/global?${metricsParams(days, orgScope)}`, {
    headers: { [USER_ID_HEADER]: userId },
  });
}

export async function fetchAgentMetrics(
  userId: string,
  slug: string,
  days: ClawMetricsDays,
  orgScope?: AdminOrgScope,
): Promise<AgentMetrics> {
  const metrics = await clawRequest<AgentMetrics>(
    `/api/v1/metrics/agent/${encodeURIComponent(slug)}?${metricsParams(days, orgScope)}`,
    { headers: { [USER_ID_HEADER]: userId } },
  );
  return openClawTexts(metrics, 'sentiment');
}

/** Same filters as the page: window, org scope and (optionally) one agent. */
const scopedParams = (
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
  agentSlug: string | undefined,
): URLSearchParams => {
  const params = new URLSearchParams(metricsParams(days, orgScope));
  if (agentSlug) params.append('agentSlug', agentSlug);
  return params;
};

export function fetchMetricsSummary(
  userId: string,
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
  agentSlug?: string,
): Promise<MetricsSummary> {
  return clawRequest(`/api/v1/metrics/summary?${scopedParams(days, orgScope, agentSlug)}`, {
    headers: { [USER_ID_HEADER]: userId },
  });
}

export function fetchMetricSessions(
  userId: string,
  kind: DrillKind,
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
  agentSlug: string | undefined,
  cursor: string | undefined,
): Promise<MetricSessionsPage> {
  const params = scopedParams(days, orgScope, agentSlug);
  params.set('kind', kind);
  params.set('limit', '25');
  if (cursor) params.set('cursor', cursor);
  else params.set('count', '1');
  return clawRequest(`/api/v1/metrics/sessions?${params}`, {
    headers: { [USER_ID_HEADER]: userId },
  });
}

export async function listMetricsAgentSlugs(
  userId: string,
  orgScope?: AdminOrgScope,
): Promise<string[]> {
  const params = new URLSearchParams({ userId, scope: 'all' });
  if (orgScope === 'all') params.set('orgScope', 'all');
  const [agents, metrics] = await Promise.all([
    clawApiRequest<Agent[]>(`/agents?${params.toString()}`).catch(() => []),
    fetchGlobalMetrics(userId, 30, orgScope).catch(() => null),
  ]);
  const slugs = new Set(agents.map(agent => agent.slug));
  metrics?.topAgents.forEach(agent => slugs.add(agent.agentSlug));
  return [...slugs].sort((a, b) => a.localeCompare(b));
}
