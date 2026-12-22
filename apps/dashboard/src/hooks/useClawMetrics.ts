import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useAuth } from './useAuth';
import {
  fetchAgentMetrics,
  fetchGlobalMetrics,
  fetchMetricSessions,
  fetchMetricsSummary,
  listMetricsAgentSlugs,
} from '../services/claw/clawMetricsService';
import type {
  AdminOrgScope,
  AgentMetrics,
  ClawMetricsDays,
  DrillKind,
  GlobalMetrics,
  MetricSessionsPage,
  MetricsSummary,
} from '../services/claw/clawMetricsTypes';

export const useClawGlobalMetrics = (
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
): UseQueryResult<GlobalMetrics, Error> => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['claw-metrics-global', days, orgScope, user?.id],
    queryFn: () => fetchGlobalMetrics(user!.id, days, orgScope),
    enabled: !!user?.id,
    staleTime: 30 * 1000,
  });
};

export const useClawAgentMetrics = (
  slug: string | undefined,
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
): UseQueryResult<AgentMetrics, Error> => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['claw-metrics-agent', slug, days, orgScope, user?.id],
    queryFn: () => fetchAgentMetrics(user!.id, slug!, days, orgScope),
    enabled: !!user?.id && !!slug,
    staleTime: 30 * 1000,
  });
};

export const useClawMetricsSummary = (
  slug: string | undefined,
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
): UseQueryResult<MetricsSummary, Error> => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['claw-metrics-summary', slug, days, orgScope, user?.id],
    queryFn: () => fetchMetricsSummary(user!.id, days, orgScope, slug),
    enabled: !!user?.id,
    staleTime: 30 * 1000,
  });
};

export const useClawMetricSessions = (
  kind: DrillKind | null,
  slug: string | undefined,
  days: ClawMetricsDays,
  orgScope: AdminOrgScope,
): UseInfiniteQueryResult<InfiniteData<MetricSessionsPage, string | undefined>, Error> => {
  const { user } = useAuth();
  return useInfiniteQuery({
    queryKey: ['claw-metrics-sessions', kind, slug, days, orgScope, user?.id],
    queryFn: ({ pageParam }) =>
      fetchMetricSessions(user!.id, kind!, days, orgScope, slug, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.page.nextCursor ?? undefined,
    enabled: !!user?.id && kind !== null,
    staleTime: 30 * 1000,
  });
};

export const useClawMetricsAgentSlugs = (
  orgScope: AdminOrgScope,
): UseQueryResult<string[], Error> => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['claw-metrics-agent-slugs', orgScope, user?.id],
    queryFn: () => listMetricsAgentSlugs(user!.id, orgScope),
    enabled: !!user?.id,
    staleTime: 60 * 1000,
  });
};
