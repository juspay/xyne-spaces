import type { EntityLinkSourceType } from '@/contexts/EntityLinkContext';
import { apiInstance } from './clients/apiClient';
import {
  BaseTicketType,
  TicketPriority,
  FormFieldType,
  type FlowStepVisibilityOptions,
} from '@xyne/shared';

export interface CreateTicketRequest {
  title: string;
  description: string;
  channelId: string;
  projectId?: string;
  ticketType: BaseTicketType;
  boardId?: string;
  sourceConversationId?: string;
  sourceMessageId?: string;
  entityLinkContext?: { sourceType: EntityLinkSourceType; sourceId: string };
}

export interface CreateTicketResponse {
  id: string;
  conversationId?: string;
  xyneId?: string;
}

export const createTicket = async (payload: CreateTicketRequest): Promise<CreateTicketResponse> => {
  const response = await apiInstance.post<CreateTicketResponse>('/tickets', payload);
  return response.data;
};

export type KanbanCountsViewMode = 'project' | 'board' | 'my-tickets' | 'desk';

export type KanbanCountsGroupBy =
  | 'none'
  | 'assignee'
  | 'createdBy'
  | 'status'
  | 'priority'
  | 'merchantId'
  | {
      type: 'formField';
      fieldId: string;
      fieldName: string;
      fieldType: FormFieldType;
    };

export interface KanbanCountsFilters {
  priority?: TicketPriority[];
  assignee?: string[];
  userGroups?: string[];
  createdBy?: string[];
  roleAssignments?: Array<{ roleId: string; userIds: string[] }>;
  dueDateStart?: number;
  dueDateEnd?: number;
  createdDateStart?: number;
  createdDateEnd?: number;
  boards?: string[];
  sourceChannels?: string[];
  tags?: string[];
  assigned?: boolean;
  created?: boolean;
  stages?: string[];
  ticketTypes?: string[];
  merchantIds?: string[];
  dynamicFields?: Record<string, string[] | { start?: number; end?: number }>;
}

export interface KanbanCountsDeskFilters {
  assignedTo?: string[];
  createdBy?: string[];
  priority?: TicketPriority[];
  stageName?: string[];
  aiCategory?: string[];
  conversationIds?: string[];
  hasAiDraft?: boolean;
  hasSubTickets?: boolean;
  userGroups?: string[];
  lastEmailAtStart?: number;
  lastEmailAtEnd?: number;
  createdAtStart?: number;
  createdAtEnd?: number;
  conversationLabelId?: string;
}

export interface KanbanCountsRequest extends FlowStepVisibilityOptions {
  viewMode: KanbanCountsViewMode;
  columnType?: 'stage' | 'status';
  projectId?: string;
  boardId?: string;
  boardIds?: string[];
  channelId?: string;
  deskFilters?: KanbanCountsDeskFilters;
  filters?: KanbanCountsFilters;
  groupBy?: KanbanCountsGroupBy;
  showOverdueOnly?: boolean;
}

export interface KanbanCountGroup {
  groupKey: string;
  displayName: string;
  totalCount: number;
  stages: Record<string, number>;
  statuses: Record<string, number>;
}

export interface KanbanCountsResponse {
  groups: KanbanCountGroup[];
}

/**
 * A text field's groups come keyed by the text as typed, which the server can't read: folded here
 * into the key the board groups by (groupTicketsByFormField), and sorted by name.
 */
const withTextGroupKeys = (
  counts: KanbanCountsResponse,
  groupBy: KanbanCountsGroupBy | undefined,
): KanbanCountsResponse => {
  if (typeof groupBy !== 'object' || groupBy.fieldType !== FormFieldType.STRING) return counts;
  return {
    groups: counts.groups
      .map(group =>
        group.groupKey === 'No Value'
          ? group
          : { ...group, groupKey: group.groupKey.toLowerCase() },
      )
      .sort((left, right) => left.displayName.localeCompare(right.displayName)),
  };
};

export const getKanbanCounts = async (
  payload: KanbanCountsRequest,
): Promise<KanbanCountsResponse> => {
  const response = await apiInstance.post<KanbanCountsResponse>('/tickets/kanban/counts', payload);
  return withTextGroupKeys(response.data, payload.groupBy);
};

/** The same counts over one SDLC track's tickets, across every board they are on. */
export interface TrackKanbanCountsRequest extends Omit<
  KanbanCountsRequest,
  'viewMode' | 'projectId' | 'boardId'
> {
  channelId: string;
  trackId: string;
}

export const getTrackKanbanCounts = async (
  payload: TrackKanbanCountsRequest,
): Promise<KanbanCountsResponse> => {
  const response = await apiInstance.post<KanbanCountsResponse>(
    '/tickets/kanban/track-counts',
    payload,
  );
  return withTextGroupKeys(response.data, payload.groupBy);
};

export interface Merchant {
  mid: string;
}

export interface MerchantsResponse {
  merchants: Merchant[];
  hasMore: boolean;
}

/**
 * Search merchants for the tickets Merchant ID filter. Bounded by `limit` server-side,
 * so the caller searches as the user types instead of holding the whole table.
 */
export const getMerchants = async (
  params: { q?: string; limit?: number } = {},
): Promise<MerchantsResponse> => {
  const response = await apiInstance.get<{
    success: boolean;
    merchants: Merchant[];
    hasMore: boolean;
  }>('/merchants', {
    params: {
      ...(params.q ? { q: params.q } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    },
  });
  return { merchants: response.data.merchants ?? [], hasMore: response.data.hasMore ?? false };
};

export interface FormFieldValueOption {
  /** Set for text values: a filter on a hidden value sends `fp` + textHash. */
  textHash: string | null;
  /** The stored text holds a DLP token (the server cannot tell in an encrypted workspace). */
  tokenized: boolean;
}

export interface FormFieldValuesResponse {
  values: string[];
  /** One entry per value, in the same order. */
  options: FormFieldValueOption[];
  hasMore: boolean;
}

/**
 * Values already stored for one custom form field, for its filter dropdown. Bounded by
 * `limit` and searched with `q` server-side, like the merchant lookup. A text field's values are
 * sealed from the server, so its caller fetches the list without `q` and searches it.
 */
export const getFormFieldValues = async (params: {
  fieldId: string;
  q?: string;
  limit?: number;
}): Promise<FormFieldValuesResponse> => {
  const response = await apiInstance.get<{
    success: boolean;
    values: string[];
    options?: FormFieldValueOption[];
    hasMore: boolean;
  }>('/form-field-values', {
    params: {
      fieldId: params.fieldId,
      ...(params.q ? { q: params.q } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    },
  });
  return {
    values: response.data.values ?? [],
    options: response.data.options ?? [],
    hasMore: response.data.hasMore ?? false,
  };
};

/**
 * The filter form of typed text values for one text field: `fingerprint` is `fp` + the value's
 * textHash, and `pii` says DLP would hide the value, so the filter keeps the fingerprint and not
 * the text. Results are in the order of `values`.
 */
export const getFormFieldFingerprints = async (
  fieldId: string,
  values: string[],
): Promise<Array<{ fingerprint: string; pii: boolean }>> => {
  const response = await apiInstance.post<{
    results: Array<{ fingerprint: string; pii: boolean }>;
  }>('/form-field-values/fingerprints', { fieldId, values });
  return response.data.results ?? [];
};
