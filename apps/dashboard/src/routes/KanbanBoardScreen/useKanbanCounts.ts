import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import {
  getKanbanCounts,
  getTrackKanbanCounts,
  type KanbanCountGroup,
  type KanbanCountsDeskFilters,
  type KanbanCountsFilters,
  type KanbanCountsGroupBy,
  type KanbanCountsRequest,
  type KanbanCountsViewMode,
} from '../../services/ticketService';
import {
  BaseTicketType,
  FormFieldType,
  TicketStatusV2,
  type FlowStepVisibilityOptions,
} from '@xyne/shared';
import { parseAssigneeFilter } from '../../zero/queries';
import { websocketService } from '../../services/clients/socketClient';
import { decryptSocketPayload } from '../../services/encryptionInterceptors';
import type { TicketFilters } from '../../components/Tickets/TicketFilters/types';
import { usePollWhenShown } from '../../hooks/usePageCoverage';
import { countsNeedRefetchForHiddenValues } from './kanbanHiddenValues';

interface UseKanbanCountsOptions extends FlowStepVisibilityOptions {
  viewMode: KanbanCountsViewMode;
  /** Count one SDLC track's tickets, from every board, instead of a board's or a project's. */
  track?: { channelId: string; trackId: string } | undefined;
  columnType?: 'stage' | 'status';
  projectId?: string;
  boardId?: string;
  boardIds?: string[];
  channelId?: string;
  deskFilters?: KanbanCountsDeskFilters;
  filters?: TicketFilters;
  groupBy?: KanbanCountsGroupBy;
  showOverdueOnly?: boolean;
  enabled?: boolean;
  currentUserId?: string;
}

interface UseKanbanCountsResult {
  groups: KanbanCountGroup[];
  groupsByKey: Map<string, KanbanCountGroup>;
  isLoading: boolean;
  error: Error | null;
}

type TicketCountsSnapshot = {
  id: string;
  workspaceId: string;
  boardId: string | null;
  channelId: string | null;
  projectId: string | null;
  stageName: string | null;
  statusV2: string | null;
  priority: string | null;
  assignedTo: string | null;
  createdBy: string | null;
  userGroupId: string | null;
  ticketType: string | null;
  merchantId?: string | null;
  isStageOverdue: boolean;
  eta: number | null;
  createdAt: number;
  tags: string[];
  roleAssignments: Array<{ roleId: string; userIds: string[] }>;
  formFieldValues: Record<string, unknown>;
};

type TicketCountsUpdateEvent = {
  operation: 'insert' | 'update';
  ticket: TicketCountsSnapshot;
  previousTicket?: TicketCountsSnapshot | null;
  timestamp: string;
};

const sortUniqueValues = <T extends string>(values?: readonly T[]): T[] | undefined => {
  if (!values || values.length === 0) return undefined;

  const uniqueValues = [...new Set(values)];
  uniqueValues.sort((left, right) => left.localeCompare(right));
  return uniqueValues;
};

const SUPPORT_TICKET_TYPE = BaseTicketType.Support;
const ALL_TICKETS_GROUP = 'All Tickets';
const UNASSIGNED_GROUP = 'Unassigned';
const NO_MERCHANT_GROUP = 'No Merchant';
const UNKNOWN_CREATOR_GROUP = 'Unknown';

const normalizeIdentity = (value: string | null | undefined): string | null => {
  if (!value) return null;
  return value.replace(/^(user:|group:|userGroup:)/, '');
};

const stringifyFormFieldValue = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
};

const isStringValue = (value: string | null): value is string => value !== null;

const getTicketCountsRooms = (request: KanbanCountsRequest, currentUserId?: string): string[] => {
  if (request.viewMode === 'project') {
    if (request.projectId) return [`ticket-counts:project:${request.projectId}`];
    if (request.boardId) return [`ticket-counts:board:${request.boardId}`];
    return (request.boardIds ?? []).map(boardId => `ticket-counts:board:${boardId}`);
  }

  if (request.viewMode === 'board') {
    if (request.projectId) return [`ticket-counts:project:${request.projectId}`];
    if (request.boardId) return [`ticket-counts:board:${request.boardId}`];
    return [];
  }

  if (request.viewMode === 'my-tickets' && currentUserId) {
    return [`ticket-counts:user:${currentUserId}`];
  }

  if (request.viewMode === 'desk' && request.boardId) {
    return [`ticket-counts:board:${request.boardId}`];
  }

  return [];
};

/**
 * A group a delta belongs to. The key is what the group is matched and created by; the name is
 * what a group created by a delta is labelled with, which is the key for everything except a
 * folded STRING value (see getFormFieldGroupKeys below).
 */
type DeltaGroup = { groupKey: string; displayName: string };

const toDeltaGroup = (groupKey: string): DeltaGroup => ({ groupKey, displayName: groupKey });

const getFormFieldGroupKeys = (
  snapshot: TicketCountsSnapshot,
  groupBy: Extract<KanbanCountsGroupBy, { type: 'formField' }>,
): DeltaGroup[] => {
  const value = snapshot.formFieldValues[groupBy.fieldId] ?? null;

  if (groupBy.fieldType === FormFieldType.MULTI_SELECT) {
    const values = Array.isArray(value) ? value : [];
    const stringValues = values.map(stringifyFormFieldValue).filter(isStringValue);
    return stringValues.length > 0 ? stringValues.map(toDeltaGroup) : [toDeltaGroup('No Value')];
  }

  if (groupBy.fieldType === FormFieldType.USER) {
    const values = Array.isArray(value) ? value : [];
    const stringValues = values.map(stringifyFormFieldValue).filter(isStringValue);
    return stringValues.length > 0 ? stringValues.map(toDeltaGroup) : [toDeltaGroup('Unassigned')];
  }

  // A STRING group is keyed by the folded value, the way the server keys it
  // (getFormFieldGroupKeys in kanbanCountsService): a column's page is fetched with an uncased
  // Vespa token, so "MID 1" and "mid 1" are one group. A delta keyed by the raw spelling would
  // match no existing group, open a duplicate column and count itself into the wrong one. The
  // spelling is kept as the name, so a value first seen through a delta is still labelled the
  // way it was typed rather than lower-cased.
  const toGroup = (stringValue: string): DeltaGroup =>
    groupBy.fieldType === FormFieldType.STRING
      ? { groupKey: stringValue.toLowerCase(), displayName: stringValue }
      : toDeltaGroup(stringValue);

  if (Array.isArray(value)) {
    const stringValues = value.map(stringifyFormFieldValue).filter(isStringValue);
    return stringValues.length > 0 ? stringValues.map(toGroup) : [toDeltaGroup('No Value')];
  }

  if (value === null || value === undefined || value === '') return [toDeltaGroup('No Value')];
  const stringValue = stringifyFormFieldValue(value);
  return stringValue ? [toGroup(stringValue)] : [toDeltaGroup('No Value')];
};

const getGroupKeys = (
  snapshot: TicketCountsSnapshot,
  groupBy: KanbanCountsGroupBy | undefined,
): DeltaGroup[] => {
  if (!groupBy || groupBy === 'none') return [toDeltaGroup(ALL_TICKETS_GROUP)];
  if (groupBy === 'assignee')
    return [toDeltaGroup(normalizeIdentity(snapshot.assignedTo) ?? UNASSIGNED_GROUP)];
  if (groupBy === 'createdBy')
    return [toDeltaGroup(normalizeIdentity(snapshot.createdBy) ?? UNKNOWN_CREATOR_GROUP)];
  if (groupBy === 'status') return [toDeltaGroup(snapshot.statusV2 ?? '')];
  if (groupBy === 'priority') return [toDeltaGroup(snapshot.priority ?? '')];
  if (groupBy === 'merchantId') return [toDeltaGroup(snapshot.merchantId ?? NO_MERCHANT_GROUP)];
  if (typeof groupBy === 'object' && groupBy.type === 'formField') {
    return getFormFieldGroupKeys(snapshot, groupBy);
  }
  return [];
};

const getStageKeys = (snapshot: TicketCountsSnapshot): string[] => {
  return snapshot.stageName ? [snapshot.stageName] : [];
};

const getStatusKeys = (snapshot: TicketCountsSnapshot): string[] => {
  return snapshot.statusV2 ? [snapshot.statusV2] : [];
};

const isSupportTicket = (snapshot: TicketCountsSnapshot): boolean =>
  snapshot.ticketType === SUPPORT_TICKET_TYPE;

const matchesFilterList = (
  value: string | null | undefined,
  candidates?: readonly string[],
): boolean => {
  if (!candidates || candidates.length === 0) return true;
  const normalizedValue = normalizeIdentity(value);
  if (!normalizedValue) return false;
  return candidates.includes(normalizedValue);
};

// Assignee-specific: understands the "unassigned" sentinel and invert marker.
const matchesAssigneeList = (
  value: string | null | undefined,
  candidates?: readonly string[],
): boolean => {
  if (!candidates || candidates.length === 0) return true;
  const { inverted, includeUnassigned, ids } = parseAssigneeFilter(candidates);
  if (!ids.length && !includeUnassigned) return true;
  const normalizedValue = normalizeIdentity(value);
  const matches = normalizedValue ? ids.includes(normalizedValue) : includeUnassigned;
  return inverted ? !matches : matches;
};

const matchesIdentity = (
  value: string | null | undefined,
  expected: string | undefined,
): boolean => {
  if (!expected) return true;
  return normalizeIdentity(value) === normalizeIdentity(expected);
};

// Count events carry no aiCategory, lastEmailAt, conversation, draft, sub-ticket or label
// data, so a desk filtered on any of these has to refetch instead of applying the delta.
const hasUnmatchableDeskFilter = (filters: KanbanCountsDeskFilters | undefined): boolean =>
  !!filters &&
  (!!filters.aiCategory?.length ||
    filters.conversationIds !== undefined ||
    !!filters.hasAiDraft ||
    !!filters.hasSubTickets ||
    filters.lastEmailAtStart !== undefined ||
    filters.lastEmailAtEnd !== undefined ||
    !!filters.conversationLabelId);

const matchesDeskFilters = (
  snapshot: TicketCountsSnapshot,
  filters: KanbanCountsDeskFilters | undefined,
): boolean => {
  if (!filters) return true;
  if (filters.assignedTo?.length && !matchesAssigneeList(snapshot.assignedTo, filters.assignedTo))
    return false;
  if (filters.createdBy?.length && !filters.createdBy.includes(snapshot.createdBy ?? ''))
    return false;
  if (filters.priority?.length && !filters.priority.includes(snapshot.priority as never))
    return false;
  if (filters.stageName?.length && !filters.stageName.includes(snapshot.stageName ?? ''))
    return false;
  if (filters.userGroups?.length && !filters.userGroups.includes(snapshot.userGroupId ?? ''))
    return false;
  if (filters.createdAtStart !== undefined && snapshot.createdAt < filters.createdAtStart)
    return false;
  if (filters.createdAtEnd !== undefined && snapshot.createdAt > filters.createdAtEnd) return false;
  return true;
};

const matchesRequest = (
  snapshot: TicketCountsSnapshot,
  request: KanbanCountsRequest,
  currentUserId?: string,
): boolean => {
  if (request.viewMode === 'desk') {
    if (snapshot.channelId !== request.channelId) return false;
    if (!matchesDeskFilters(snapshot, request.deskFilters)) return false;
  } else if (isSupportTicket(snapshot)) {
    return false;
  }

  if (request.boardId && snapshot.boardId !== request.boardId) return false;
  if (request.projectId && !request.boardId && snapshot.projectId !== request.projectId)
    return false;
  if (request.viewMode === 'my-tickets' && currentUserId) {
    const assignedMatch = matchesIdentity(snapshot.assignedTo, currentUserId);
    const createdMatch = matchesIdentity(snapshot.createdBy, currentUserId);
    if (
      (request.filters?.assigned && !request.filters?.created && !assignedMatch) ||
      (request.filters?.created && !request.filters?.assigned && !createdMatch) ||
      (request.filters?.assigned && request.filters?.created && !assignedMatch && !createdMatch)
    ) {
      return false;
    }
    if (
      !request.filters?.assigned &&
      !request.filters?.created &&
      !assignedMatch &&
      !createdMatch
    ) {
      return false;
    }
  }

  const filters = request.filters;
  if (!filters) return true;

  if (filters.boards?.length && !filters.boards.includes(snapshot.boardId ?? '')) return false;
  if (filters.sourceChannels?.length && !filters.sourceChannels.includes(snapshot.channelId ?? ''))
    return false;
  if (filters.priority?.length && !filters.priority.includes(snapshot.priority as never))
    return false;
  if (filters.assignee?.length && !matchesAssigneeList(snapshot.assignedTo, filters.assignee))
    return false;
  if (filters.createdBy?.length && !matchesFilterList(snapshot.createdBy, filters.createdBy))
    return false;
  if (filters.userGroups?.length && !matchesFilterList(snapshot.userGroupId, filters.userGroups))
    return false;
  if (filters.tags?.length && !filters.tags.some(tag => snapshot.tags.includes(tag))) return false;
  if (filters.roleAssignments?.length) {
    for (const ra of filters.roleAssignments) {
      if (!ra.userIds.length) continue;
      const snap = snapshot.roleAssignments.find(s => s.roleId === ra.roleId);
      if (!snap || !ra.userIds.some(u => snap.userIds.includes(u))) return false;
    }
  }
  if (filters.dueDateStart !== undefined && (snapshot.eta ?? 0) < filters.dueDateStart)
    return false;
  if (filters.dueDateEnd !== undefined && (snapshot.eta ?? 0) > filters.dueDateEnd) return false;
  if (filters.createdDateStart !== undefined && snapshot.createdAt < filters.createdDateStart)
    return false;
  if (filters.createdDateEnd !== undefined && snapshot.createdAt > filters.createdDateEnd)
    return false;
  if (filters.stages?.length && !filters.stages.includes(snapshot.stageName ?? '')) return false;
  if (filters.ticketTypes?.length && !filters.ticketTypes.includes(snapshot.ticketType ?? ''))
    return false;
  if (filters.merchantIds?.length && !filters.merchantIds.includes(snapshot.merchantId ?? ''))
    return false;
  if (filters.assigned !== undefined) {
    const isAssigned = Boolean(snapshot.assignedTo);
    if (filters.assigned !== isAssigned) return false;
  }
  if (filters.created !== undefined) {
    const isCreated = currentUserId ? matchesIdentity(snapshot.createdBy, currentUserId) : false;
    if (filters.created !== isCreated) return false;
  }

  if (filters.dynamicFields) {
    for (const [fieldId, filterValue] of Object.entries(filters.dynamicFields)) {
      const value = snapshot.formFieldValues[fieldId] ?? null;

      if (Array.isArray(filterValue)) {
        // Whole-value match against any selected value, case-insensitive. This decides which
        // live updates move a badge, so it has to be the rule the counts it adjusts were
        // computed with — matchesDynamicFilter in kanbanCountsService. Fold case on both
        // sides: a ticket written as "mid 1" belongs to the same count as "MID 1".
        const needles = new Set(filterValue.map(filter => filter.toLowerCase()));
        if (Array.isArray(value)) {
          if (!value.some(item => typeof item === 'string' && needles.has(item.toLowerCase())))
            return false;
        } else {
          const scalarValue =
            typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
              ? String(value)
              : null;
          if (!scalarValue) return false;
          if (!needles.has(scalarValue.toLowerCase())) return false;
        }
      } else {
        const scalarValue =
          typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
            ? String(value)
            : null;
        if (!scalarValue) return false;
        const timestamp = new Date(scalarValue).getTime();
        if (Number.isNaN(timestamp)) return false;
        if (filterValue.start !== undefined && timestamp < filterValue.start) return false;
        if (filterValue.end !== undefined && timestamp > filterValue.end) return false;
      }
    }
  }

  if (request.showOverdueOnly) {
    const isTerminal =
      snapshot.statusV2 === TicketStatusV2.COMPLETED ||
      snapshot.statusV2 === TicketStatusV2.CANCELLED;
    if (isTerminal) return false;
    if (!snapshot.isStageOverdue) return false;
  }

  return true;
};

const cloneGroup = (group: KanbanCountGroup): KanbanCountGroup => ({
  ...group,
  stages: { ...group.stages },
  statuses: { ...group.statuses },
});

const applyCountDelta = (
  group: KanbanCountGroup,
  keys: string[],
  delta: number,
  field: 'stages' | 'statuses',
): void => {
  for (const key of keys) {
    const nextCount = (group[field][key] ?? 0) + delta;
    if (nextCount <= 0) {
      delete group[field][key];
    } else {
      group[field][key] = nextCount;
    }
  }
};

const applyGroupDelta = (
  groups: KanbanCountGroup[],
  deltaGroups: DeltaGroup[],
  stageKeys: string[],
  statusKeys: string[],
  delta: number,
  columnType: 'stage' | 'status',
): KanbanCountGroup[] => {
  const nextGroups = groups.map(cloneGroup);
  for (const { groupKey, displayName } of deltaGroups) {
    // Snapshot keys may be `user:`-prefixed while deltas are bare — match both.
    const groupIndex = nextGroups.findIndex(
      group => group.groupKey === groupKey || normalizeIdentity(group.groupKey) === groupKey,
    );
    let group = groupIndex >= 0 ? nextGroups[groupIndex] : null;

    if (!group) {
      if (delta <= 0) continue;
      group = {
        groupKey,
        displayName,
        totalCount: 0,
        stages: {},
        statuses: {},
      };
      nextGroups.push(group);
    }

    group.totalCount += delta;
    if (columnType === 'status') {
      applyCountDelta(group, statusKeys, delta, 'statuses');
    } else {
      applyCountDelta(group, stageKeys, delta, 'stages');
    }
  }

  // Drop emptied groups only after every key applied.
  return nextGroups
    .filter(group => group.totalCount > 0)
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
};

const applyTicketCountsUpdate = (
  current: { groups: KanbanCountGroup[] } | undefined,
  request: KanbanCountsRequest,
  event: TicketCountsUpdateEvent,
  currentUserId?: string,
): { groups: KanbanCountGroup[] } | undefined => {
  if (!current) return current;
  if (
    event.ticket.workspaceId &&
    request.projectId &&
    event.ticket.projectId !== request.projectId &&
    !request.boardId
  ) {
    // If scoped by project, the ticket must belong to that project.
    if (request.viewMode !== 'my-tickets' && event.ticket.projectId !== request.projectId) {
      return current;
    }
  }

  const previousMatches = event.previousTicket
    ? matchesRequest(event.previousTicket, request, currentUserId)
    : false;
  const currentMatches = matchesRequest(event.ticket, request, currentUserId);

  if (!previousMatches && !currentMatches) return current;

  let nextGroups = current.groups;
  const columnType = request.columnType ?? 'stage';

  if (previousMatches && event.previousTicket) {
    const previousGroups = getGroupKeys(event.previousTicket, request.groupBy);
    if (previousGroups.length > 0) {
      const previousStageKeys = getStageKeys(event.previousTicket);
      const previousStatusKeys = getStatusKeys(event.previousTicket);
      nextGroups = applyGroupDelta(
        nextGroups,
        previousGroups,
        previousStageKeys,
        previousStatusKeys,
        -1,
        columnType,
      );
    }
  }

  if (currentMatches) {
    const currentGroups = getGroupKeys(event.ticket, request.groupBy);
    if (currentGroups.length > 0) {
      const currentStageKeys = getStageKeys(event.ticket);
      const currentStatusKeys = getStatusKeys(event.ticket);
      nextGroups = applyGroupDelta(
        nextGroups,
        currentGroups,
        currentStageKeys,
        currentStatusKeys,
        1,
        columnType,
      );
    }
  }

  return { groups: [...nextGroups] };
};

const normalizeDynamicFields = (
  dynamicFields?: TicketFilters['dynamicFields'],
): KanbanCountsFilters['dynamicFields'] | undefined => {
  if (!dynamicFields) return undefined;

  const entries: Array<readonly [string, string[] | { start?: number; end?: number }]> = [];

  for (const [fieldId, filterValue] of Object.entries(dynamicFields).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (Array.isArray(filterValue)) {
      const normalizedValues = sortUniqueValues(filterValue);
      if (!normalizedValues) continue;

      entries.push([fieldId, normalizedValues]);
      continue;
    }

    const normalizedRange: { start?: number; end?: number } = {};
    if (filterValue.start !== undefined) normalizedRange.start = filterValue.start;
    if (filterValue.end !== undefined) normalizedRange.end = filterValue.end;

    if (Object.keys(normalizedRange).length === 0) continue;

    entries.push([fieldId, normalizedRange]);
  }

  if (entries.length === 0) return undefined;

  return Object.fromEntries(entries);
};

const normalizeFilters = (filters?: TicketFilters): KanbanCountsFilters | undefined => {
  if (!filters) return undefined;

  const normalized: KanbanCountsFilters = {};

  const priority = sortUniqueValues(filters.priority);
  if (priority) normalized.priority = priority;

  const assignee = sortUniqueValues(filters.assignee);
  if (assignee) normalized.assignee = assignee;

  const userGroups = sortUniqueValues(filters.userGroups);
  if (userGroups) normalized.userGroups = userGroups;

  const createdBy = sortUniqueValues(filters.createdBy);
  if (createdBy) normalized.createdBy = createdBy;

  if (filters.roleAssignments?.length) {
    const roleAssignments = filters.roleAssignments
      .filter(ra => ra.userIds.length > 0)
      .map(ra => ({
        roleId: ra.roleId,
        userIds: sortUniqueValues(ra.userIds) ?? [],
      }))
      .sort((a, b) => a.roleId.localeCompare(b.roleId));
    if (roleAssignments.length) normalized.roleAssignments = roleAssignments;
  }

  if (filters.dueDateStart !== undefined) normalized.dueDateStart = filters.dueDateStart;
  if (filters.dueDateEnd !== undefined) normalized.dueDateEnd = filters.dueDateEnd;
  if (filters.createdDateStart !== undefined)
    normalized.createdDateStart = filters.createdDateStart;
  if (filters.createdDateEnd !== undefined) normalized.createdDateEnd = filters.createdDateEnd;

  const boards = sortUniqueValues(filters.boards);
  if (boards) normalized.boards = boards;

  const sourceChannels = sortUniqueValues(filters.sourceChannels);
  if (sourceChannels) normalized.sourceChannels = sourceChannels;

  const tags = sortUniqueValues(filters.tags);
  if (tags) normalized.tags = tags;

  if (filters.assigned !== undefined) normalized.assigned = filters.assigned;
  if (filters.created !== undefined) normalized.created = filters.created;

  const stages = sortUniqueValues(filters.stages);
  if (stages) normalized.stages = stages;

  const ticketTypes = sortUniqueValues(filters.ticketTypes);
  if (ticketTypes) normalized.ticketTypes = ticketTypes;

  const merchantIds = sortUniqueValues(filters.merchantIds);
  if (merchantIds) normalized.merchantIds = merchantIds;

  const dynamicFields = normalizeDynamicFields(filters.dynamicFields);
  if (dynamicFields) normalized.dynamicFields = dynamicFields;

  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

const toRequest = (options: UseKanbanCountsOptions): KanbanCountsRequest => {
  const request: KanbanCountsRequest = {
    viewMode: options.viewMode,
  };

  if (options.columnType !== undefined) request.columnType = options.columnType;
  if (options.projectId !== undefined) request.projectId = options.projectId;
  if (options.boardId !== undefined) request.boardId = options.boardId;
  if (options.boardIds !== undefined) request.boardIds = options.boardIds;
  if (options.channelId !== undefined) request.channelId = options.channelId;
  if (options.deskFilters !== undefined) request.deskFilters = options.deskFilters;
  if (options.excludeFlowSteps !== undefined) request.excludeFlowSteps = options.excludeFlowSteps;

  const normalizedFilters = normalizeFilters(options.filters);
  if (normalizedFilters) request.filters = normalizedFilters;

  if (options.groupBy !== undefined) request.groupBy = options.groupBy;
  if (options.showOverdueOnly !== undefined) request.showOverdueOnly = options.showOverdueOnly;

  return request;
};

export const useKanbanCounts = (options: UseKanbanCountsOptions): UseKanbanCountsResult => {
  const rawRequest = toRequest(options);
  const track = options.track;
  const requestKey = JSON.stringify({ ...rawRequest, track });
  const request = useMemo(() => rawRequest, [requestKey]);
  const queryClient = useQueryClient();
  // A board's or project's counts keep the key they have always had.
  const queryKey = useMemo(
    () =>
      track ? ['tickets', 'kanban-counts', request, track] : ['tickets', 'kanban-counts', request],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- track is part of requestKey
    [request, requestKey],
  );

  const isTrack = Boolean(track);
  const ticketCountsRooms = useMemo(
    () =>
      isTrack && !request.projectId && !request.boardId
        ? []
        : getTicketCountsRooms(request, options.currentUserId),
    [isTrack, options.currentUserId, request],
  );

  // A track across all its boards has no single board's room to hear changes on, so
  // its counts are refreshed on a timer instead.
  const pollTrackCounts = isTrack && ticketCountsRooms.length === 0;
  // Nor, under full-page search, refetched on a counts event: marked stale, and fetched on return.
  const shown = usePollWhenShown(queryKey);

  const query = useQuery({
    queryKey,
    ...(pollTrackCounts
      ? { refetchInterval: (): number | false => (shown() ? 30_000 : false) }
      : {}),
    queryFn: () => {
      if (!track) return getKanbanCounts(request);
      const { viewMode: _viewMode, projectId: _projectId, boardId: _boardId, ...rest } = request;
      return getTrackKanbanCounts({ ...rest, ...track });
    },
    enabled: options.enabled ?? true,
    staleTime: 10 * 60 * 1000,
  });

  const groups = useMemo(() => query.data?.groups ?? [], [query.data?.groups]);
  const groupsByKey = useMemo(
    () => new Map(groups.map(group => [group.groupKey, group])),
    [groups],
  );

  useEffect(() => {
    if (!(options.enabled ?? true)) return;
    if (ticketCountsRooms.length === 0) return;

    let cancelled = false;
    const refetchCounts = (): void => {
      void queryClient.invalidateQueries({
        queryKey,
        refetchType: shown() ? 'active' : 'none',
      });
    };
    const applyCountsUpdate = (event: TicketCountsUpdateEvent): void => {
      if (cancelled) return;

      // Live count snapshots do not carry rootId. Refetch aggregate-board
      // counts so materialized flow steps cannot leak into the total. Nor do they
      // say which track a ticket is in, so a track's counts are refetched too.
      if (request.excludeFlowSteps || hasUnmatchableDeskFilter(request.deskFilters) || track) {
        refetchCounts();
        return;
      }
      // Nor do they carry a value's fingerprint, which is what a filter on a hidden value matches
      // and what a hidden-value group is keyed on (kanbanHiddenValues.ts).
      if (countsNeedRefetchForHiddenValues(request, event)) {
        refetchCounts();
        return;
      }

      queryClient.setQueryData<{ groups: KanbanCountGroup[] }>(queryKey, current =>
        applyTicketCountsUpdate(current, request, event, options.currentUserId),
      );
    };
    // A text field's value arrives encrypted for this tab. Events apply one at a time, in order.
    let pending: Promise<void> = Promise.resolve();
    const handleCountsUpdate = (event: TicketCountsUpdateEvent): void => {
      pending = pending
        .then(() => decryptSocketPayload(event))
        .then(applyCountsUpdate)
        .catch(() => {
          if (!cancelled) refetchCounts();
        });
    };
    const handleSocketConnect = (): void => {
      if (cancelled) return;
      ticketCountsRooms.forEach(room =>
        websocketService.emit('subscribe_to_ticket_counts', { room }),
      );
    };

    const subscribe = async (): Promise<void> => {
      try {
        if (!websocketService.isConnectedToServer()) {
          await websocketService.connect();
        }
        if (cancelled) return;
        websocketService.on<TicketCountsUpdateEvent>(
          'ticket_counts_room_updated',
          handleCountsUpdate,
        );
        websocketService.on('connect', handleSocketConnect);
        ticketCountsRooms.forEach(room =>
          websocketService.emit('subscribe_to_ticket_counts', { room }),
        );
      } catch {
        // Ignore websocket failures; counts will continue to work from the API snapshot.
      }
    };

    void subscribe();

    return () => {
      cancelled = true;
      websocketService.removeListener<TicketCountsUpdateEvent>(
        'ticket_counts_room_updated',
        handleCountsUpdate,
      );
      websocketService.removeListener('connect', handleSocketConnect);
      ticketCountsRooms.forEach(room =>
        websocketService.emit('unsubscribe_from_ticket_counts', { room }),
      );
    };
  }, [
    options.currentUserId,
    options.enabled,
    queryClient,
    requestKey,
    ticketCountsRooms,
    queryKey,
    shown,
  ]);

  return {
    groups,
    groupsByKey,
    isLoading: query.isLoading,
    error: query.error,
  };
};
