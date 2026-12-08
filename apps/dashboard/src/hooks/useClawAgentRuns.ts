import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useAuth } from './useAuth';
import { listAgentRuns, type AgentRunPage } from '../services/claw/clawRunsService';
import type { AgentRunStatus } from '../services/claw/clawRunsTypes';

export type AgentRunStatusFilter = AgentRunStatus | 'all';

const DAY_MS = 24 * 60 * 60 * 1000;

export const useClawAgentRuns = (
  agentSlug: string | undefined,
  options: {
    status: AgentRunStatusFilter;
    allUsers: boolean;
    days: number;
    userId: string;
    page: number;
    pageSize: number;
  },
): UseQueryResult<AgentRunPage, Error> => {
  const { user } = useAuth();
  const userId = user?.id;

  return useQuery({
    queryKey: ['claw-agent-runs', agentSlug, userId, options],
    queryFn: () => {
      const now = Date.now();
      return listAgentRuns(userId!, agentSlug, {
        ...(options.status !== 'all' ? { status: options.status } : {}),
        ...(options.userId ? { userId: options.userId } : {}),
        allUsers: options.allUsers,
        from: new Date(now - options.days * DAY_MS).toISOString(),
        to: new Date(now).toISOString(),
        limit: options.pageSize,
        offset: (options.page - 1) * options.pageSize,
      });
    },
    enabled: !!agentSlug && !!userId,
    staleTime: 15 * 1000,
    placeholderData: keepPreviousData,
  });
};
