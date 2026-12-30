import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { FormFieldType, containsDlpToken } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { comparableFormValue, filterTextHash } from '@/utils/formEntityValueHash';
import { findFormEntityValues, type StoredFormValue } from '@/database/repositories/formEntityValueRepository';
import {
  buildKanbanTicketWhere,
  type KanbanFormFieldGroup,
  type KanbanGroupBy,
  type KanbanTicketQueryContext,
} from './kanbanQueryBuilder';

/** Tickets the grouped-row fallback (a form field group or filter) counts; above it the answer is `truncated`. */
const MAX_FALLBACK_TICKETS = 10_000;

export const TICKET_ENTITY_TYPE = 'TICKET';
export const NO_VALUE_GROUP = 'No Value';
/** The group of a hidden (DLP-tokenized) value whose fingerprint is not stored yet. The dashboard uses the same name (kanbanHiddenValues.ts). */
const HIDDEN_VALUE_GROUP = 'Hidden value';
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

export type FormEntityValueRow = {
  entityId: string;
  fieldId: string;
  value: StoredFormValue;
  textHash: string | null;
};

export type KanbanStageCounts = Record<string, number>;

/** Names a group: a form field's text, sealed, or a plain name (a user, a status, an option). */
type GroupName = string | UnreadableString;

export type KanbanCountGroup = {
  groupKey: UnreadableString;
  displayName: UnreadableString;
  totalCount: number;
  stages: KanbanStageCounts;
  statuses: KanbanStageCounts;
};

/** A group while it is counted: `name` is what it is shown and, for text, matched by in the client. */
type CountedGroup = Omit<KanbanCountGroup, 'groupKey' | 'displayName'> & { groupKey: string; name: GroupName };

export type KanbanCountsResponse = {
  groups: KanbanCountGroup[];
  truncated?: boolean;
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
  entry: FormEntityValueRow,
  filterValue: string[] | { start?: number; end?: number },
): boolean => {
  const value = comparableFormValue(entry);
  if (Array.isArray(filterValue)) {
    // Text is sealed: its hash already folds case and compares the whole value.
    if (entry.value instanceof UnreadableString) return filterValue.some(text => filterTextHash(text) === value);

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

  const scalarValue = entry.value instanceof UnreadableString ? null : getScalarValue(value);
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
): Array<{ groupKey: string; displayName: GroupName }> => {
  const fieldEntry = formValuesByTicketId
    .get(ticketId)
    ?.find(value => value.fieldId === groupBy.fieldId);
  const actualValue = fieldEntry ? comparableFormValue(fieldEntry) : null;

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
    // The name shown keeps the spelling of the first ticket counted into the group. Sealed text is
    // grouped by its hash, which folds case too; the dashboard folds the name to get the key
    // groupTicketsByFormField uses.
    const text = fieldEntry?.value;
    if (text instanceof UnreadableString) return [{ groupKey: scalarValue, displayName: text }];
    // Plain text that holds a DLP token: every stored copy of one hidden value has its own token,
    // so the text would give one group per ticket. Its fingerprint (textHash, of the original
    // value) is the same for all of them, and is what sealed text is grouped by above.
    if (containsDlpToken(scalarValue)) {
      const fingerprint = fieldEntry?.textHash;
      return [{ groupKey: fingerprint && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : HIDDEN_VALUE_GROUP, displayName: scalarValue }];
    }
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
  groupsByKey: Map<string, CountedGroup>,
  groupKey: string,
  name: GroupName,
  columnType: KanbanCountColumnType,
  columnValue: string,
): void => {
  const group = groupsByKey.get(groupKey) ?? {
    groupKey,
    name,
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
  groupsByKey: Map<string, CountedGroup>,
  groupKey: string,
  name: GroupName,
  columnType: KanbanCountColumnType,
  columnValue: string,
  count: number,
): void => {
  const group = groupsByKey.get(groupKey) ?? {
    groupKey,
    name,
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

const sortName = (name: GroupName): string => (name instanceof UnreadableString ? '' : name);

/**
 * The counted groups as the answer carries them. A sealed name can't be sorted or folded here, so
 * it is the group's key too: the dashboard folds it into the key and sorts by it.
 */
const countsAnswer = (groupsByKey: Map<string, CountedGroup>, truncated = false): KanbanCountsResponse => ({
  groups: [...groupsByKey.values()]
    .sort((a, b) => sortName(a.name).localeCompare(sortName(b.name)))
    .map(({ groupKey, name, ...counts }) => {
      const displayName = name instanceof UnreadableString ? name : UnreadableString.make(name);
      return { ...counts, groupKey: name instanceof UnreadableString ? name : UnreadableString.make(groupKey), displayName };
    }),
  ...(truncated ? { truncated } : {}),
});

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
  const groupsByKey = new Map<string, CountedGroup>();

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

    return countsAnswer(groupsByKey);
  }

  const fallbackGroupFields = isFormFieldGroup(groupBy)
    ? []
    : getBuiltInGroupByFields(groupBy);
  const fallbackFields = [...new Set(['id', countField, ...fallbackGroupFields])] as Array<
    'id' | 'assignedTo' | 'createdBy' | 'stageName' | 'statusV2' | 'priority' | 'merchantId'
  >;

  // One row per ticket: capped, so a wide view grouped by a form field never loads a whole workspace.
  const rows = (await db.ticket.groupBy({
    by: fallbackFields,
    where,
    orderBy: { id: 'asc' },
    take: MAX_FALLBACK_TICKETS + 1,
    _count: {
      _all: true,
    },
  })) as unknown as KanbanCountGroupedRow[];
  const truncated = rows.length > MAX_FALLBACK_TICKETS;
  const tickets = truncated ? rows.slice(0, MAX_FALLBACK_TICKETS) : rows;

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
    const groupKeys = isFormFieldGroup(groupBy)
      ? getFormFieldGroupKeys(ticket.id, groupBy, formValuesByTicketId)
      : [getBuiltInGroupKey(ticket, groupBy)];

    for (const group of groupKeys) {
      addTicketToGroup(
        groupsByKey,
        group.groupKey,
        group.displayName,
        countColumnType,
        ticket[countField] ?? '',
      );
    }
  }

  return countsAnswer(groupsByKey, truncated);
};
