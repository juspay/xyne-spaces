import { useQuery, UseQueryResult } from '@tanstack/react-query';
import type {
  DeskAgentHours,
  DeskAssignmentOverview,
  DeskMetricsAggregateResponse,
  DeskMetricsDateBasis,
  DeskMetricsResponse,
  TicketPriority,
} from '@xyne/shared';
import {
  getAggregateDeskMetrics,
  getDeskAgentHours,
  getDeskAssignmentOverview,
  getDeskMetrics,
  type CustomFieldFilter,
} from '../services/deskMetricsService';
import { usePollWhenShown } from './usePageCoverage';

export function useDeskMetrics(
  channelId: string | null,
  timeRange: string,
  enabled: boolean,
  assigneeIds?: string[],
  customFieldFilter?: CustomFieldFilter,
  stageNames?: string[],
  priorities?: TicketPriority[],
  userGroupIds?: string[],
  tagValues?: string[],
  aiCategories?: string[],
): UseQueryResult<DeskMetricsResponse> {
  const sortedStageNames = [...(stageNames ?? [])].sort();
  const sortedAssigneeIds = [...(assigneeIds ?? [])].sort();
  const sortedPriorities = [...(priorities ?? [])].sort();
  const sortedUserGroupIds = [...(userGroupIds ?? [])].sort();
  const sortedTagValues = [...(tagValues ?? [])].sort();
  const sortedAiCategories = [...(aiCategories ?? [])].sort();
  return useQuery({
    queryKey: [
      'desk-metrics',
      channelId,
      timeRange,
      sortedAssigneeIds,
      customFieldFilter ?? null,
      sortedStageNames,
      sortedPriorities,
      sortedUserGroupIds,
      sortedTagValues,
      sortedAiCategories,
    ],
    queryFn: () =>
      getDeskMetrics(
        channelId as string,
        timeRange,
        sortedAssigneeIds,
        customFieldFilter,
        sortedStageNames,
        sortedPriorities,
        sortedUserGroupIds,
        sortedTagValues,
        sortedAiCategories,
      ),
    enabled: enabled && !!channelId,
    retry: 1,
  });
}

export function useAggregateDeskMetrics(
  channelIds: string[],
  timeRange: string,
  enabled: boolean,
  assigneeIds?: string[],
  customFieldFilter?: CustomFieldFilter,
  stageNames?: string[],
  priorities?: TicketPriority[],
  userGroupIds?: string[],
  tagValues?: string[],
  aiCategories?: string[],
  dateBasis: DeskMetricsDateBasis = 'created',
): UseQueryResult<DeskMetricsAggregateResponse> {
  const sortedIds = [...channelIds].sort();
  const sortedAssigneeIds = [...(assigneeIds ?? [])].sort();
  const sortedStageNames = [...(stageNames ?? [])].sort();
  const sortedPriorities = [...(priorities ?? [])].sort();
  const sortedUserGroupIds = [...(userGroupIds ?? [])].sort();
  const sortedTagValues = [...(tagValues ?? [])].sort();
  const sortedAiCategories = [...(aiCategories ?? [])].sort();
  const idsKey = sortedIds.join(',');
  return useQuery({
    queryKey: [
      'desk-metrics-aggregate',
      idsKey,
      timeRange,
      dateBasis,
      sortedAssigneeIds,
      customFieldFilter ?? null,
      sortedStageNames,
      sortedPriorities,
      sortedUserGroupIds,
      sortedTagValues,
      sortedAiCategories,
    ],
    queryFn: () =>
      getAggregateDeskMetrics(
        sortedIds,
        timeRange,
        sortedAssigneeIds,
        customFieldFilter,
        sortedStageNames,
        sortedPriorities,
        sortedUserGroupIds,
        sortedTagValues,
        sortedAiCategories,
        dateBasis,
      ),
    enabled: enabled && sortedIds.length > 0,
    retry: 1,
  });
}

/** The desk's queue view. It refreshes on its own while shown: the queue changes by the minute. */
export function useDeskAssignmentOverview(
  channelId: string,
  timeRange: string,
  enabled: boolean,
): UseQueryResult<DeskAssignmentOverview> {
  const queryKey = ['desk-assignment-overview', channelId, timeRange];
  const shown = usePollWhenShown(queryKey);
  return useQuery({
    queryKey,
    queryFn: () => getDeskAssignmentOverview(channelId, timeRange),
    enabled,
    retry: 1,
    refetchInterval: () => (shown() ? 30_000 : false),
    refetchOnWindowFocus: () => shown(),
    refetchOnReconnect: () => shown(),
  });
}

/** One day's closes by agent and hour. It refreshes on its own while shown and `live` is set. */
export function useDeskAgentHours(
  channelId: string,
  dayStartMs: number,
  live: boolean,
): UseQueryResult<DeskAgentHours> {
  const queryKey = ['desk-agent-hours', channelId, dayStartMs];
  const shown = usePollWhenShown(queryKey);
  return useQuery({
    queryKey,
    queryFn: () => getDeskAgentHours(channelId, dayStartMs),
    retry: 1,
    refetchInterval: () => (live && shown() ? 60_000 : false),
    refetchOnWindowFocus: () => live && shown(),
    refetchOnReconnect: () => shown(),
  });
}
