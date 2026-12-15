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
 * A STRING form field's group comes named by its text (`displayText`, encrypted on the wire and
 * read here) with `groupKey` its hash: keyed by the lower-cased text instead, as the board keys
 * its columns (getFormFieldGroupKeys in useKanbanCounts).
 */
const withTextGroups = (
  data: Omit<KanbanCountsResponse, 'groups'> & {
    groups: Array<KanbanCountGroup & { displayText?: string }>;
  },
): KanbanCountsResponse => ({
  ...data,
  groups: data.groups.map(({ displayText, ...group }) =>
    displayText
      ? { ...group, groupKey: displayText.toLowerCase(), displayName: displayText }
      : group,
  ),
});

export const getKanbanCounts = async (
  payload: KanbanCountsRequest,
): Promise<KanbanCountsResponse> => {
  const response = await apiInstance.post<KanbanCountsResponse>('/tickets/kanban/counts', payload);
  return withTextGroups(response.data);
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
  return withTextGroups(response.data);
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

export interface FormFieldValuesResponse {
  values: string[];
  hasMore: boolean;
}

/**
 * Values already stored for one custom form field, for its filter dropdown, most common first,
 * bounded by `limit`. A STRING field's values come as `text` (encrypted, readable here), so `q`
 * only narrows the other fields' values: callers filter the list themselves.
 */
export const getFormFieldValues = async (params: {
  fieldId: string;
  q?: string;
  limit?: number;
}): Promise<FormFieldValuesResponse> => {
  const response = await apiInstance.get<{
    success: boolean;
    values: Array<{ value?: string; text?: string }>;
    hasMore: boolean;
  }>('/form-field-values', {
    params: {
      fieldId: params.fieldId,
      ...(params.q ? { q: params.q } : {}),
      ...(params.limit ? { limit: params.limit } : {}),
    },
  });
  const values = (response.data.values ?? []).flatMap(entry => {
    const value = entry.value ?? entry.text;
    return value ? [value] : [];
  });
  return { values, hasMore: response.data.hasMore ?? false };
};
