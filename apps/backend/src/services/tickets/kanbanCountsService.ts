import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { FormFieldType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { type FormEntityValue, findFormEntityValues } from '@/database/repositories/formEntityValueRepository';
import { formEntityValueTextHash } from '@/utils/formEntityValueHash';
import {
  buildKanbanTicketWhere,
  type KanbanFormFieldGroup,
  type KanbanGroupBy,
  type KanbanTicketQueryContext,
} from './kanbanQueryBuilder';

export const TICKET_ENTITY_TYPE = 'TICKET';
export const NO_VALUE_GROUP = 'No Value';
export const UNASSIGNED_GROUP = 'Unassigned';
export const ALL_TICKETS_GROUP = 'All Tickets';
export const UNKNOWN_CREATOR_GROUP = 'Unknown';
export const NO_MERCHANT_GROUP = 'No Merchant';

type KanbanCountTicket = {
  id: string;
  stageName: string;
  assignedTo: string | null;
  createdBy: string;
  statusV2: string;
  priority: string;
  merchantId?: string | null;
};

type KanbanCountGroupedRow = {
  id: string;
  stageName?: string;
  statusV2?: string;
  assignedTo: string | null;
  createdBy: string;
  priority: string;
  merchantId?: string | null;
  _count: {
    _all: number;
  };
};

/** A STRING field's text is sealed: it is matched and grouped by its hash (lower(trim(text))). */
export type FormEntityValueRow = {
  entityId: string;
  fieldId: string;
  value: FormEntityValue;
  textHash: string | null;
};

export type KanbanStageCounts = Record<string, number>;

export type KanbanCountGroup = {
  groupKey: string;
  displayName: string;
  /** A STRING field's group: its text (sealed) names it, `displayName` is empty, `groupKey` is the text's hash. */
  displayText?: UnreadableString;
  totalCount: number;
  stages: KanbanStageCounts;
  statuses: KanbanStageCounts;
};

export type KanbanCountsResponse = {
  groups: KanbanCountGroup[];
};

type KanbanCountColumnType = 'stage' | 'status';
type KanbanCountField = 'stageName' | 'statusV2';

export const isFormFieldGroup = (
  groupBy: KanbanGroupBy | undefined,
): groupBy is KanbanFormFieldGroup =>
  typeof groupBy === 'object' && groupBy !== null && groupBy.type === 'formField';

const getScalarValue = (value: Prisma.JsonValue | null): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
};

const getJsonValueStrings = (value: Prisma.JsonValue | null): string[] => {
  if (value === null) return [];
  if (Array.isArray(value)) {
    return value.flatMap(item => getJsonValueStrings(item));
  }

  const scalar = getScalarValue(value);
  if (scalar) return [scalar];

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const candidate = record.id ?? record.value ?? record.label ?? record.name ?? record.fieldValue;
    if (typeof candidate === 'string' && candidate.length > 0) return [candidate];
    if (typeof candidate === 'number' || typeof candidate === 'boolean') return [String(candidate)];
  }

  return [];
};

export const getFormEntityValuesByTicketId = (
  formEntityValues: FormEntityValueRow[],
): Map<string, FormEntityValueRow[]> => {
  const valuesByTicketId = new Map<string, FormEntityValueRow[]>();

  for (const formEntityValue of formEntityValues) {
    const values = valuesByTicketId.get(formEntityValue.entityId) ?? [];
    values.push(formEntityValue);
    valuesByTicketId.set(formEntityValue.entityId, values);
  }

  return valuesByTicketId;
};

const matchesDynamicFilter = (
  { value, textHash }: Pick<FormEntityValueRow, 'value' | 'textHash'>,
  filterValue: string[] | { start?: number; end?: number },
): boolean => {
  // A text is matched whole, case-insensitively, through its hash: the same rule as below.
  if (value instanceof UnreadableString) {
    return Array.isArray(filterValue) && textHash !== null && filterValue.some(needle => formEntityValueTextHash(needle) === textHash);
  }
  if (Array.isArray(filterValue)) {
    const normalizedValues = getJsonValueStrings(value);
    if (normalizedValues.length === 0) return false;

    // Whole-value match against any selected value, case-insensitive — the rule the column
    // itself is fetched with. `formFields.fieldValue` is an uncased Vespa attribute, so its
    // token match folds case and compares the entire value; the substring rule a lone value
    // used to get counted tickets no column could list. Mirrors matchesDynamicFieldValue in
    // the dashboard and matchesRequest in useKanbanCounts, which applies the live deltas.
    const needles = new Set(filterValue.map(value => value.toLowerCase()));
    return normalizedValues.some(item => needles.has(item.toLowerCase()));
  }

  const scalarValue = getScalarValue(value);
  if (!scalarValue) return false;

  const timestamp = new Date(scalarValue).getTime();
  if (Number.isNaN(timestamp)) return false;
  if (filterValue.start !== undefined && timestamp < filterValue.start) return false;
  if (filterValue.end !== undefined && timestamp > filterValue.end) return false;
  return true;
};

export const filterTicketsByDynamicFields = <T extends { id: string }>(
  tickets: T[],
  dynamicFields: NonNullable<KanbanTicketQueryContext['filters']>['dynamicFields'],
  formValuesByTicketId: Map<string, FormEntityValueRow[]>,
): T[] => {
  if (!dynamicFields || Object.keys(dynamicFields).length === 0) return tickets;

  return tickets.filter(ticket => {
    const ticketFormValues = formValuesByTicketId.get(ticket.id) ?? [];

    for (const [fieldId, filterValue] of Object.entries(dynamicFields)) {
      const fieldEntry = ticketFormValues.find(value => value.fieldId === fieldId);
      if (!fieldEntry || !matchesDynamicFilter(fieldEntry, filterValue)) {
        return false;
      }
    }

    return true;
  });
};

export const getFormFieldGroupKeys = (
  ticketId: string,
  groupBy: KanbanFormFieldGroup,
  formValuesByTicketId: Map<string, FormEntityValueRow[]>,
): Array<{ groupKey: string; displayName: string; displayText?: UnreadableString }> => {
  const fieldEntry = formValuesByTicketId
    .get(ticketId)
    ?.find(value => value.fieldId === groupBy.fieldId);
  const actualValue = fieldEntry?.value ?? null;

  // A STRING field's text: one group per hash (which folds case and spaces, as the key below
  // does), named by one of its texts, sealed. The client keys it by that text once it reads it.
  if (actualValue instanceof UnreadableString) {
    return fieldEntry?.textHash
      ? [{ groupKey: fieldEntry.textHash, displayName: '', displayText: actualValue }]
      : [{ groupKey: NO_VALUE_GROUP, displayName: NO_VALUE_GROUP }];
  }

  if (groupBy.fieldType === FormFieldType.MULTI_SELECT) {
    const values = getJsonValueStrings(actualValue);
    if (values.length === 0) {
      return [{ groupKey: NO_VALUE_GROUP, displayName: NO_VALUE_GROUP }];
    }

    return values.map(value => ({ groupKey: value, displayName: value }));
  }

  if (groupBy.fieldType === FormFieldType.USER) {
    const userIds = getJsonValueStrings(actualValue);
    if (userIds.length === 0) {
      return [{ groupKey: UNASSIGNED_GROUP, displayName: UNASSIGNED_GROUP }];
    }

    return userIds.map(userId => ({ groupKey: userId, displayName: userId }));
  }

  const scalarValue = getScalarValue(actualValue);
  if (!scalarValue) return [{ groupKey: NO_VALUE_GROUP, displayName: NO_VALUE_GROUP }];

  if (groupBy.fieldType === FormFieldType.STRING) {
    // One group per value regardless of spelling. A column's page is selected by a Vespa
    // token, and `formFields.fieldValue` is an uncased attribute, so the page for "MID 1"
    // and the page for "mid 1" return the same rows — as two groups each ticket would show
    // up in both columns and neither badge would match what is listed under it.
    // groupTicketsByFormField in the dashboard folds the key the same way; the name shown
    // keeps the spelling of the first ticket counted into the group.
    return [{ groupKey: scalarValue.toLowerCase(), displayName: scalarValue }];
  }

  return [{ groupKey: scalarValue, displayName: scalarValue }];
};

const getBuiltInGroupKey = (
  ticket: Pick<KanbanCountTicket, 'assignedTo'> & {
    createdBy?: string;
    statusV2?: string;
    priority?: string;
    merchantId?: string | null;
  },
  groupBy: Exclude<KanbanGroupBy, KanbanFormFieldGroup> | undefined,
): { groupKey: string; displayName: string } => {
  if (groupBy === 'assignee') {
    const groupKey = ticket.assignedTo ?? UNASSIGNED_GROUP;
    return { groupKey, displayName: groupKey };
  }

  if (groupBy === 'createdBy') {
    const groupKey = ticket.createdBy || UNKNOWN_CREATOR_GROUP;
    return { groupKey, displayName: groupKey };
  }

  if (groupBy === 'status') {
    const groupKey = ticket.statusV2 ?? '';
    return { groupKey, displayName: groupKey };
  }

  if (groupBy === 'priority') {
    const groupKey = ticket.priority ?? '';
    return { groupKey, displayName: groupKey };
  }

  if (groupBy === 'merchantId') {
    const groupKey = ticket.merchantId ?? NO_MERCHANT_GROUP;
    return { groupKey, displayName: groupKey };
  }

  return { groupKey: ALL_TICKETS_GROUP, displayName: ALL_TICKETS_GROUP };
};

const addTicketToGroup = (
  groupsByKey: Map<string, KanbanCountGroup>,
  groupKey: string,
  displayName: string,
  columnType: KanbanCountColumnType,
  columnValue: string,
  displayText?: UnreadableString,
): void => {
  const group = groupsByKey.get(groupKey) ?? {
    groupKey,
    displayName,
    ...(displayText && { displayText }),
    totalCount: 0,
    stages: {},
    statuses: {},
  };

  group.totalCount += 1;
  if (columnType === 'status') {
    group.statuses[columnValue] = (group.statuses[columnValue] ?? 0) + 1;
  } else {
    group.stages[columnValue] = (group.stages[columnValue] ?? 0) + 1;
  }
  groupsByKey.set(groupKey, group);
};

const addAggregateRowToGroup = (
  groupsByKey: Map<string, KanbanCountGroup>,
  groupKey: string,
  displayName: string,
  columnType: KanbanCountColumnType,
  columnValue: string,
  count: number,
): void => {
  const group = groupsByKey.get(groupKey) ?? {
    groupKey,
    displayName,
    totalCount: 0,
    stages: {},
    statuses: {},
  };

  group.totalCount += count;
  if (columnType === 'status') {
    group.statuses[columnValue] = (group.statuses[columnValue] ?? 0) + count;
  } else {
    group.stages[columnValue] = (group.stages[columnValue] ?? 0) + count;
  }
  groupsByKey.set(groupKey, group);
};

const getBuiltInGroupByFields = (
  groupBy: Exclude<KanbanGroupBy, KanbanFormFieldGroup> | undefined,
): Array<'assignedTo' | 'createdBy' | 'statusV2' | 'priority' | 'merchantId'> => {
  if (groupBy === 'assignee') return ['assignedTo'];
  if (groupBy === 'createdBy') return ['createdBy'];
  if (groupBy === 'status') return ['statusV2'];
  if (groupBy === 'priority') return ['priority'];
  if (groupBy === 'merchantId') return ['merchantId'];
  return [];
};

const getCountColumnType = (context: KanbanTicketQueryContext): KanbanCountColumnType => {
  if (context.columnType) return context.columnType;
  if (context.viewMode === 'board' || context.boardId) return 'stage';
  return 'status';
};

const getCountField = (columnType: KanbanCountColumnType): KanbanCountField =>
  columnType === 'status' ? 'statusV2' : 'stageName';

export const getKanbanCounts = async (
  context: KanbanTicketQueryContext,
  /** Narrows the tickets counted beyond what the context describes — one track's. */
  scope?: Prisma.TicketWhereInput,
): Promise<KanbanCountsResponse> => {
  const where = scope
    ? { AND: [buildKanbanTicketWhere(context), scope] }
    : buildKanbanTicketWhere(context);
  const dynamicFieldIds = Object.keys(context.filters?.dynamicFields ?? {});
  const groupBy = context.groupBy ?? 'none';
  const countColumnType = getCountColumnType(context);
  const countField = getCountField(countColumnType);
  const groupsByKey = new Map<string, KanbanCountGroup>();

  logger.info('[KanbanCountsService] Building ticket count query', {
    viewMode: context.viewMode,
    projectId: context.projectId ?? null,
    boardId: context.boardId ?? null,
    userId: context.userId ?? null,
    groupId: context.groupId ?? null,
    groupBy,
    countColumnType,
    hasDynamicFields: dynamicFieldIds.length > 0,
    where,
  });

  if (!isFormFieldGroup(groupBy) && dynamicFieldIds.length === 0) {
    const groupFields = getBuiltInGroupByFields(groupBy);
    const aggregateGroupFields = [...new Set([...groupFields, countField])] as Array<
      'assignedTo' | 'createdBy' | 'stageName' | 'statusV2' | 'priority' | 'merchantId'
    >;

    logger.info('[KanbanCountsService] Executing aggregate counts query', {
      by: aggregateGroupFields,
      where,
      mode: 'aggregate',
    });

    const aggregateRows = (await db.ticket.groupBy({
      by: aggregateGroupFields,
      where,
      _count: {
        _all: true,
      },
    })) as unknown as KanbanCountGroupedRow[];

    for (const row of aggregateRows) {
      const group = getBuiltInGroupKey(
        {
          assignedTo: row.assignedTo,
          createdBy: row.createdBy,
          statusV2: row.statusV2,
          priority: row.priority,
          merchantId: row.merchantId,
        },
        groupBy,
      );
      addAggregateRowToGroup(
        groupsByKey,
        group.groupKey,
        group.displayName,
        countColumnType,
        row[countField] ?? '',
        row._count._all,
      );
    }

    return {
      groups: [...groupsByKey.values()].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    };
  }

  const fallbackGroupFields = isFormFieldGroup(groupBy)
    ? []
    : getBuiltInGroupByFields(groupBy);
  const fallbackFields = [...new Set(['id', countField, ...fallbackGroupFields])] as Array<
    'id' | 'assignedTo' | 'createdBy' | 'stageName' | 'statusV2' | 'priority' | 'merchantId'
  >;

  const tickets = (await db.ticket.groupBy({
    by: fallbackFields,
    where,
    _count: {
      _all: true,
    },
  })) as unknown as KanbanCountGroupedRow[];

  const formFieldIds = new Set<string>(dynamicFieldIds);
  if (isFormFieldGroup(groupBy)) {
    formFieldIds.add(groupBy.fieldId);
  }

  logger.info('[KanbanCountsService] Executing fallback count query', {
    mode: 'grouped-row-fallback',
    by: fallbackFields,
    where,
    formFieldIds: [...formFieldIds],
  });

  const formEntityValues =
    tickets.length > 0 && formFieldIds.size > 0
      ? await findFormEntityValues(db, {
          where: {
            entityType: TICKET_ENTITY_TYPE,
            entityId: { in: tickets.map(ticket => ticket.id) },
            fieldId: { in: [...formFieldIds] },
          },
        })
      : [];

  const formValuesByTicketId = getFormEntityValuesByTicketId(
    formEntityValues.map(row => ({ entityId: row.entityId, fieldId: row.fieldId, value: row.value, textHash: row.textHash })),
  );
  const filteredTickets = filterTicketsByDynamicFields(
    tickets,
    context.filters?.dynamicFields,
    formValuesByTicketId,
  );

  for (const ticket of filteredTickets) {
    const groupKeys: Array<{ groupKey: string; displayName: string; displayText?: UnreadableString }> = isFormFieldGroup(groupBy)
      ? getFormFieldGroupKeys(ticket.id, groupBy, formValuesByTicketId)
      : [getBuiltInGroupKey(ticket, groupBy)];

    for (const group of groupKeys) {
      addTicketToGroup(
        groupsByKey,
        group.groupKey,
        group.displayName,
        countColumnType,
        ticket[countField] ?? '',
        group.displayText,
      );
    }
  }

  return {
    groups: [...groupsByKey.values()].sort((a, b) => a.displayName.localeCompare(b.displayName)),
  };
};
