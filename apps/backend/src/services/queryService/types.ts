import { FormEntityType } from '@xyne/shared';
import {
  ANALYTICS_QUERY_COMPARISON_OPERATORS,
  ANALYTICS_QUERY_ENTITY_TYPES,
  ANALYTICS_QUERY_LOGICAL_OPERATORS,
  type AnalyticsQuery,
  type AnalyticsQueryFieldCondition,
  type AnalyticsQueryLogicalFilter,
} from '@xyne/spec';

// The request (its schema and limits) is the route contract's, in @xyne/spec
// (contract/api/analytics-query). The names below are the query builder's.
export { ANALYTICS_QUERY_MAX_LIMIT as MAX_QUERY_LIMIT } from '@xyne/spec';

export const SUPPORTED_ENTITY_TYPES = ANALYTICS_QUERY_ENTITY_TYPES;

export type SupportedEntityType = (typeof SUPPORTED_ENTITY_TYPES)[number];

export function isSupportedEntityType(entityType: string): entityType is SupportedEntityType {
  return (SUPPORTED_ENTITY_TYPES as readonly string[]).includes(entityType);
}

export const ENTITY_TYPE_TO_PRISMA_MODEL: Record<SupportedEntityType, string> = {
  [FormEntityType.TICKET]: 'Ticket',
  USER_WORKLOAD_MAPPING: 'UserWorkloadMapping',
};

export function getPrismaModelName(entityType: SupportedEntityType): string {
  return ENTITY_TYPE_TO_PRISMA_MODEL[entityType];
}

export function isValidFormEntityType(entityType: string): entityType is FormEntityType {
  return Object.values(FormEntityType).includes(entityType as FormEntityType);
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

export const PARTIAL_MATCH_OPERATORS: readonly ComparisonOperator[] = ['contains', 'startsWith', 'endsWith'];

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
  enumType?: string;
  enumValues?: string[];
  fieldId?: string;
  /** Text stored encrypted: matched whole (through its hash), never by part. */
  exactMatchOnly?: boolean;
}

export interface AvailableFields {
  system: FieldInfo[];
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
