import { FormEntityType } from '@xyne/shared';
import { Prisma } from '@prisma/client';
import {
  ANALYTICS_QUERY_COMPARISON_OPERATORS,
  ANALYTICS_QUERY_ENTITY_TYPES,
  ANALYTICS_QUERY_LOGICAL_OPERATORS,
  type AnalyticsQuery,
  type AnalyticsQueryEntityType,
  type AnalyticsQueryFieldCondition,
  type AnalyticsQueryLogicalFilter,
} from '@xyne/spec';

// The request (its schema and limits) is the route contract's, in @xyne/spec
// (contract/api/analytics-query). The names below are the query builder's.
export { ANALYTICS_QUERY_MAX_LIMIT as MAX_QUERY_LIMIT } from '@xyne/spec';

/** The entity types the query may read are the contract's (ANALYTICS_QUERY_ENTITY_TYPES). */
export function isSupportedEntityType(entityType: string): entityType is AnalyticsQueryEntityType {
  return (ANALYTICS_QUERY_ENTITY_TYPES as readonly string[]).includes(entityType);
}

/**
 * Each entity the query may read: its Prisma model, and the columns analytics may read on it.
 * Both are typed by the generated Prisma client, so a renamed or removed column (or model) fails
 * the build instead of quietly dropping out of the field list.
 *
 * Anything not listed (ids of internal records, routing handles, deprecated columns, ticket text)
 * is not selectable, filterable or groupable. Only plaintext structured columns belong here: a
 * client-encrypted column (UNREADABLE_COLUMNS in zero/unreadableColumns.ts) holds ciphertext that
 * filters and groups cannot match. Ticket text (title and description) is left out: the
 * description is encrypted, and the title is free text that is to be encrypted the same way.
 */
export const ANALYTICS_ENTITIES = {
  [FormEntityType.TICKET]: {
    model: Prisma.ModelName.Ticket,
    columns: [
      'id', 'xyneId', 'status', 'statusV2', 'priority', 'stageName', 'ticketType',
      'assignedTo', 'createdBy', 'updatedBy', 'closedBy',
      'projectId', 'boardId', 'channelId', 'userGroupId',
      'createdAt', 'updatedAt', 'statusUpdatedAt', 'closedAt', 'eta', 'firstRespondedAt', 'lastEmailAt',
      'isStageOverdue', 'isArchived', 'emailCount',
      'aiCategory', 'aiSubCategory', 'aiPriority',
    ] satisfies readonly Prisma.TicketScalarFieldEnum[],
  },
  USER_WORKLOAD_MAPPING: {
    model: Prisma.ModelName.UserWorkloadMapping,
    columns: [
      'id', 'userId', 'userGroupId', 'boardId', 'activeTasks', 'totalTasks', 'createdAt', 'updatedAt', 'createdBy',
    ] satisfies readonly Prisma.UserWorkloadMappingScalarFieldEnum[],
  },
} as const satisfies Record<AnalyticsQueryEntityType, { model: Prisma.ModelName; columns: readonly string[] }>;

export function getPrismaModelName(entityType: AnalyticsQueryEntityType): Prisma.ModelName {
  return ANALYTICS_ENTITIES[entityType].model;
}

export const LOGICAL_OPERATORS = ANALYTICS_QUERY_LOGICAL_OPERATORS;
export type LogicalOperator = (typeof LOGICAL_OPERATORS)[number];

export const COMPARISON_OPERATORS = ANALYTICS_QUERY_COMPARISON_OPERATORS;
export type ComparisonOperator = (typeof COMPARISON_OPERATORS)[number];


export const SINGLE_VALUE_OPERATORS = [
  'equals',
  'notEquals',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'startsWith',
  'endsWith',
] as const;


export const ARRAY_VALUE_OPERATORS = ['in', 'notIn', 'between'] as const;

export type FieldCondition = AnalyticsQueryFieldCondition;
export type LogicalFilter = AnalyticsQueryLogicalFilter;

/**
 * Type guard to check if a filter is a LogicalFilter
 */
export function isLogicalFilter(filter: unknown): filter is LogicalFilter {
  return (
    typeof filter === 'object' &&
    filter !== null &&
    'operator' in filter &&
    (filter.operator === 'AND' || filter.operator === 'OR') &&
    'conditions' in filter &&
    Array.isArray((filter as LogicalFilter).conditions)
  );
}

/** A checked query (the route contract's body). */
export type GenericQuery = AnalyticsQuery;

/**
 * Aggregation function
 */
export interface Aggregation {
  function: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
  field: string;
  alias?: string;
}

/**
 * Order by clause
 */
export interface OrderBy {
  field: string;
  direction: 'ASC' | 'DESC';
}

export type FieldType = 'string' | 'number' | 'boolean' | 'date' | 'select';

/**
 * Normalize value based on operator type
 * - Single-value operators: extract first value from arrays
 */
export function normalizeValueForOperator(operator: string, value: unknown): unknown {
  if (SINGLE_VALUE_OPERATORS.includes(operator as any) && Array.isArray(value)) {
    return value[0];
  }
  return value;
}


const TYPE_SPECIFIC_OPERATORS: Record<FieldType, ComparisonOperator[]> = {
  string: ['in', 'notIn', 'contains', 'startsWith', 'endsWith'],
  number: ['in', 'notIn', 'gt', 'gte', 'lt', 'lte', 'between'],
  boolean: [],
  date: ['gt', 'gte', 'lt', 'lte', 'between'],
  select: ['in', 'notIn'],
};

const UNIVERSAL_OPERATORS: ComparisonOperator[] = ['equals', 'notEquals', 'isEmpty', 'isNotEmpty'];

export function isOperatorValidForType(operator: ComparisonOperator, fieldType: FieldType): boolean {

  if (UNIVERSAL_OPERATORS.includes(operator)) {
    return true;
  }
  return TYPE_SPECIFIC_OPERATORS[fieldType]?.includes(operator) ?? false;
}

export interface FieldInfo {
  name: string;
  type: FieldType;
  sortable: boolean;
  filterable: boolean;
  aggregatable: boolean;
  description?: string;
}

export interface AvailableFields {
  system: FieldInfo[];
  /** Always empty: custom-field values are not read (their text is encrypted). Kept for the answer's shape. */
  custom: FieldInfo[];
}

export interface QueryResult {
  success: boolean;
  data?: Record<string, unknown>[];
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  metadata?: {
    count: number;
    executionTimeMs: number;
  };
}
