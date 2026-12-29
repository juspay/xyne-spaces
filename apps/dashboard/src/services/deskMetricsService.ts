import type {
  DeskAgentHours,
  DeskAssignmentOverview,
  DeskMetricsAggregateResponse,
  DeskMetricsDateBasis,
  DeskMetricsResponse,
  TicketPriority,
} from '@xyne/shared';
import { apiInstance } from './clients/apiClient';

export type PerKeyFilter = { values?: string[]; textTerms?: string[] };
export type CustomFieldFilter = {
  keys: string[];
  perKeyFilters?: Record<string, PerKeyFilter>;
};

/** Text fields' values come apart from the rest (they are sealed from the server): put them together. */
const withTextFields = <T extends DeskMetricsResponse>(metrics: T): T => ({
  ...metrics,
  tickets: metrics.tickets.map(ticket =>
    ticket.customFieldTexts?.length
      ? {
          ...ticket,
          customFields: {
            ...ticket.customFields,
            ...Object.fromEntries(
              ticket.customFieldTexts.map(({ field, value }) => [field, value]),
            ),
          },
        }
      : ticket,
  ),
});

export async function getDeskMetrics(
  channelId: string,
  timeRange: string,
  assigneeIds?: string[],
  customFieldFilter?: CustomFieldFilter,
  stageNames?: string[],
  priorities?: TicketPriority[],
  userGroupIds?: string[],
  tagValues?: string[],
  aiCategories?: string[],
): Promise<DeskMetricsResponse> {
  const params: Record<string, string> = { timeRange };
  if (assigneeIds && assigneeIds.length > 0) params['assigneeIds'] = JSON.stringify(assigneeIds);
  if (stageNames && stageNames.length > 0) params['stageNames'] = JSON.stringify(stageNames);
  if (priorities && priorities.length > 0) params['priorities'] = JSON.stringify(priorities);
  if (userGroupIds && userGroupIds.length > 0)
    params['userGroupIds'] = JSON.stringify(userGroupIds);
  if (tagValues && tagValues.length > 0) params['tagValues'] = JSON.stringify(tagValues);
  if (aiCategories && aiCategories.length > 0)
    params['aiCategories'] = JSON.stringify(aiCategories);
  if (customFieldFilter && customFieldFilter.keys.length > 0) {
    params['customFieldKeys'] = JSON.stringify(customFieldFilter.keys);
    if (customFieldFilter.perKeyFilters)
      params['customFieldPerKeyFilters'] = JSON.stringify(customFieldFilter.perKeyFilters);
  }
  const { data } = await apiInstance.get<DeskMetricsResponse>(`/channels/${channelId}/metrics`, {
    params,
  });
  return withTextFields(data);
}

export async function getAggregateDeskMetrics(
  channelIds: string[],
  timeRange: string,
  assigneeIds?: string[],
  customFieldFilter?: CustomFieldFilter,
  stageNames?: string[],
  priorities?: TicketPriority[],
  userGroupIds?: string[],
  tagValues?: string[],
  aiCategories?: string[],
  dateBasis?: DeskMetricsDateBasis,
): Promise<DeskMetricsAggregateResponse> {
  const params: Record<string, string> = {
    timeRange,
    channelIds: channelIds.join(','),
  };
  if (dateBasis === 'active') params['dateBasis'] = dateBasis;
  if (assigneeIds && assigneeIds.length > 0) params['assigneeIds'] = JSON.stringify(assigneeIds);
  if (stageNames && stageNames.length > 0) params['stageNames'] = JSON.stringify(stageNames);
  if (priorities && priorities.length > 0) params['priorities'] = JSON.stringify(priorities);
  if (userGroupIds && userGroupIds.length > 0)
    params['userGroupIds'] = JSON.stringify(userGroupIds);
  if (tagValues && tagValues.length > 0) params['tagValues'] = JSON.stringify(tagValues);
  if (aiCategories && aiCategories.length > 0)
    params['aiCategories'] = JSON.stringify(aiCategories);
  if (customFieldFilter && customFieldFilter.keys.length > 0) {
    params['customFieldKeys'] = JSON.stringify(customFieldFilter.keys);
    if (customFieldFilter.perKeyFilters)
      params['customFieldPerKeyFilters'] = JSON.stringify(customFieldFilter.perKeyFilters);
  }
  const { data } = await apiInstance.get<DeskMetricsAggregateResponse>('/desk-metrics/aggregate', {
    params,
  });
  return withTextFields(data);
}

export async function getDeskAssignmentOverview(
  channelId: string,
  timeRange: string,
): Promise<DeskAssignmentOverview> {
  const { data } = await apiInstance.get<DeskAssignmentOverview>(
    `/channels/${channelId}/metrics/assignment`,
    { params: { timeRange } },
  );
  return data;
}

export async function getDeskAgentHours(
  channelId: string,
  dayStartMs: number,
): Promise<DeskAgentHours> {
  const { data } = await apiInstance.get<DeskAgentHours>(
    `/channels/${channelId}/metrics/agent-hours`,
    { params: { dayStart: dayStartMs } },
  );
  return data;
}
