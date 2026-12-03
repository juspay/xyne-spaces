import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { FormEntityType, QueryVisualizationType } from '../../enums.js';

// ── Analytics query (/analytics-query): the query builder's field list, saving a query, and running one ──
// Logged-in users in a workspace with ANALYTICS admin access (admins and owners). Rows are still
// filtered by the table's ACL. Numbers and plain columns only: nothing in the body is encrypted.

/**
 * The only tables the query may read. Adding one here exposes every queryable column of that
 * model to any user with ANALYTICS access (rows are still filtered by its ACL), so check the
 * model's columns before extending this list.
 */
export const ANALYTICS_QUERY_ENTITY_TYPES = [FormEntityType.TICKET, 'USER_WORKLOAD_MAPPING'] as const;
export type AnalyticsQueryEntityType = (typeof ANALYTICS_QUERY_ENTITY_TYPES)[number];

export const ANALYTICS_QUERY_LOGICAL_OPERATORS = ['AND', 'OR'] as const;
export type AnalyticsQueryLogicalOperator = (typeof ANALYTICS_QUERY_LOGICAL_OPERATORS)[number];

export const ANALYTICS_QUERY_COMPARISON_OPERATORS = [
  'equals',
  'notEquals',
  'in',
  'notIn',
  'contains',
  'startsWith',
  'endsWith',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'isEmpty',
  'isNotEmpty',
] as const;
export type AnalyticsQueryComparisonOperator = (typeof ANALYTICS_QUERY_COMPARISON_OPERATORS)[number];

/** A single filter on a field: one of the entity's queryable columns. */
export interface AnalyticsQueryFieldCondition {
  field: string;
  operator: AnalyticsQueryComparisonOperator;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  value?: any;
}

/** Conditions combined with AND / OR; groups nest. */
export interface AnalyticsQueryLogicalFilter {
  operator: AnalyticsQueryLogicalOperator;
  conditions: (AnalyticsQueryFieldCondition | AnalyticsQueryLogicalFilter)[];
}

// ── Request limits. The body ends up as Prisma arguments, so every list and string is bounded.
// Unknown keys are stripped, not refused (saved dashboards carry UI-only keys such as
// visualizationType); only the declared keys reach the query builder.

export const ANALYTICS_QUERY_MAX_LIMIT = 10000;
/** Postgres reads and discards every skipped row, so deep pages cost as much as big ones. */
const MAX_OFFSET = ANALYTICS_QUERY_MAX_LIMIT;
/** contains / startsWith / endsWith scan text on every ticket in scope; a few per query at most. */
const MAX_TEXT_MATCH_CONDITIONS = 3;
const TEXT_MATCH_OPERATORS = new Set<string>(['contains', 'startsWith', 'endsWith']);
const MAX_FIELD_NAME_LENGTH = 128;
const MAX_FILTER_DEPTH = 5;
const MAX_FILTER_CONDITIONS = 100;
/** Conditions plus the groups holding them. */
const MAX_FILTER_NODES = MAX_FILTER_CONDITIONS * 2;
const MAX_VALUE_LIST_LENGTH = 1000;

/**
 * A column name; anything else cannot name a real field. Custom fields (`custom.<fieldId>`) are
 * refused: their values live in form_entity_values, whose text is encrypted.
 */
const fieldName = z
  .string()
  .min(1)
  .max(MAX_FIELD_NAME_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid field name (custom fields are not supported)');

const scalarValue = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

/**
 * The picker sends `{ id, name }` for user/board/project options (any other keys are
 * stripped). Only `id` is ever used, and it must be a scalar: an object here would be passed
 * to Prisma as a filter of its own.
 */
const optionValue = z.object({ id: z.union([z.string().max(1000), z.number()]), name: z.string().max(1000).optional() });

const filterValue = z.union([
  scalarValue,
  optionValue,
  z.array(z.union([scalarValue, optionValue])).max(MAX_VALUE_LIST_LENGTH),
]);

const RESERVED_ALIASES = new Set(['__proto__', 'constructor', 'prototype']);

const aggregation = z.object({
  function: z.enum(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']),
  field: fieldName,
  // Free text from the dashboard ("Avg (hrs)", "% done", non-English names). It is only
  // ever a key of a plain result object, so only the prototype-related names are refused.
  alias: z
    .string()
    .min(1)
    .max(200)
    .refine((a) => !RESERVED_ALIASES.has(a), 'Invalid alias')
    .optional(),
});

const orderBy = z.object({ field: fieldName, direction: z.enum(['ASC', 'DESC']) });

const fieldCondition = z.object({
  field: fieldName,
  operator: z.enum(ANALYTICS_QUERY_COMPARISON_OPERATORS),
  value: filterValue.optional(),
});

const logicalFilter: z.ZodType<AnalyticsQueryLogicalFilter> = z.lazy(() =>
  z.object({
    operator: z.enum(ANALYTICS_QUERY_LOGICAL_OPERATORS),
    conditions: z.array(z.union([fieldCondition, logicalFilter])).min(1).max(MAX_FILTER_CONDITIONS),
  }),
) as z.ZodType<AnalyticsQueryLogicalFilter>;

/**
 * Depth and size of the raw filter tree, checked before zod walks it: its recursive schema
 * would otherwise follow an arbitrarily deep tree (a 10mb body nests ~300k levels) and overflow
 * the stack. Iterative, and stops at the first limit it passes.
 */
function filterShapeProblem(raw: unknown): string | null {
  const pending: Array<{ node: unknown; depth: number }> = [{ node: raw, depth: 1 }];
  let nodes = 0;
  while (pending.length > 0) {
    const { node, depth } = pending.pop()!;
    if (++nodes > MAX_FILTER_NODES) return `Filters may hold at most ${MAX_FILTER_CONDITIONS} conditions`;
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const conditions = (node as { conditions?: unknown }).conditions;
    if (!Array.isArray(conditions)) continue;
    if (depth > MAX_FILTER_DEPTH) return `Filters may nest at most ${MAX_FILTER_DEPTH} levels`;
    if (conditions.length > MAX_FILTER_CONDITIONS) return `Filters may hold at most ${MAX_FILTER_CONDITIONS} conditions`;
    for (const condition of conditions) pending.push({ node: condition, depth: depth + 1 });
  }
  return null;
}

function countTextMatches(filter: AnalyticsQueryLogicalFilter): number {
  let n = 0;
  for (const c of filter.conditions) {
    if ('conditions' in c) n += countTextMatches(c);
    else if (TEXT_MATCH_OPERATORS.has(c.operator)) n += 1;
  }
  return n;
}

const analyticsQueryObject = z
  .object({
    entityType: z.enum(ANALYTICS_QUERY_ENTITY_TYPES),
    projectId: z.string().max(MAX_FIELD_NAME_LENGTH).optional(),
    select: z.array(fieldName).max(200).optional(),
    filters: logicalFilter.optional(),
    aggregations: z.array(aggregation).max(20).optional(),
    groupBy: z.array(fieldName).max(5).optional(),
    orderBy: z.array(orderBy).max(5).optional(),
    limit: z.number().int().positive().max(ANALYTICS_QUERY_MAX_LIMIT).optional(),
    offset: z.number().int().nonnegative().max(MAX_OFFSET).optional(),
    dateGranularity: z.enum(['hour', 'day', 'week', 'month']).optional(),
  })
  .superRefine((q, ctx) => {
    // A grouped result row holds each groupBy column and each aggregation under its alias, so an
    // alias equal to a column (or another alias) would overwrite it with a different number.
    const taken = new Set<string>(['id', ...(q.groupBy ?? [])]);
    for (const agg of q.aggregations ?? []) {
      const key = agg.alias ?? `${agg.function.toLowerCase()}_${agg.field}`;
      if (taken.has(key)) ctx.addIssue({ code: 'custom', message: `Alias '${key}' is already a column of the result` });
      taken.add(key);
    }
    if (q.filters && countTextMatches(q.filters) > MAX_TEXT_MATCH_CONDITIONS) {
      ctx.addIssue({
        code: 'custom',
        message: `Use at most ${MAX_TEXT_MATCH_CONDITIONS} "contains", "starts with" or "ends with" conditions`,
      });
    }
  });

/** The query body: the filter tree's depth and size first (see filterShapeProblem), then the schema. */
export const analyticsQueryBody = z.preprocess((raw, ctx) => {
  const filters = raw && typeof raw === 'object' ? (raw as { filters?: unknown }).filters : undefined;
  const problem = filters === undefined ? null : filterShapeProblem(filters);
  if (problem) ctx.addIssue({ code: 'custom', message: problem, input: raw });
  return raw;
}, analyticsQueryObject);

export type AnalyticsQuery = z.output<typeof analyticsQueryObject>;

// ── Answers ──

const fieldInfo = z.object({
  name: z.string(),
  type: z.enum(['string', 'number', 'boolean', 'date', 'select']),
  sortable: z.boolean(),
  filterable: z.boolean(),
  aggregatable: z.boolean(),
  description: z.string().optional(),
  enumType: z.string().optional(),
  enumValues: z.array(z.string()).optional(),
  fieldId: z.string().optional(),
});

/** `/analytics-query`: the analytics query builder. Key order is the mount order. */
export const analyticsQuery = route('/analytics-query', {
  /** The fields the query builder offers for an entity type. */
  fields: {
    method: 'GET',
    path: '/fields',
    query: z.object({ entityType: z.enum(ANALYTICS_QUERY_ENTITY_TYPES) }),
    response: z.object({
      success: z.literal(true),
      // `custom` is always empty (custom fields are not offered); kept so clients reading it keep working.
      data: z.object({ system: z.array(fieldInfo), custom: z.array(fieldInfo) }),
    }),
  },
  /**
   * Saves a query as a dashboard widget: creates it, or replaces the one `id` names. The query is
   * checked as a run checks it (an invalid one is refused, not stored), and the author is the caller.
   * With `dashboardId`, the widget is added to that dashboard (once). Answers the widget's id.
   */
  save: {
    method: 'POST',
    path: '/queries',
    body: z.object({
      id: z.string().min(1).max(MAX_FIELD_NAME_LENGTH).optional(),
      title: z.string().trim().min(1).max(200),
      visualType: z.nativeEnum(QueryVisualizationType),
      /** The widget's serialized grid cell. */
      position: z.string().max(200).optional(),
      dashboardId: z.string().min(1).max(MAX_FIELD_NAME_LENGTH).optional(),
      query: analyticsQueryBody,
    }),
    response: z.object({ success: z.literal(true), id: z.string() }),
  },
  /** Runs a query: rows, or one row per group with its aggregations. */
  run: {
    method: 'POST',
    path: '',
    body: analyticsQueryBody,
    response: z.object({
      success: z.literal(true),
      data: z.array(z.record(z.string(), z.unknown())),
      metadata: z.object({ count: z.number(), executionTimeMs: z.number() }).optional(),
    }),
  },
});
