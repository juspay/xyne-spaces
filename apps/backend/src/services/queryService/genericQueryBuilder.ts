import { Prisma } from '@prisma/client';
import {
  GenericQuery,
  Aggregation,
  QueryResult,
  LogicalFilter,
  FieldCondition,
  isLogicalFilter,
  getPrismaModelName,
  isSupportedEntityType,
  normalizeValueForOperator,
  MAX_QUERY_LIMIT,
} from './types';
import type { AnalyticsQueryEntityType } from '@xyne/spec';
import { PrismaFieldType, getFieldMetadata, getModelFields, hasField } from './genericFieldRegistry';
import type { Db } from '@/database/db';
import { logger } from '@/utils/logger';

/** The reads the builder makes on a model (see getModel). */
interface ReadDelegate {
  findMany(args: object): Promise<unknown[]>;
  aggregate(args: object): Promise<unknown>;
  groupBy(args: object): Promise<unknown[]>;
}

/** Returned to the caller instead of the raw error, which can carry Prisma's view of the schema. */
function executionFailure(code: string, error: unknown, startTime: number): QueryResult {
  const details = { executionTimeMs: Date.now() - startTime };
  logger.error('[analytics-query] execution failed', { code, error });
  return { success: false, error: { code, message: 'Query execution failed', details } };
}

const QUERY_TIMEOUT = 30000;

/**
 * Execute a promise with timeout protection
 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = QUERY_TIMEOUT
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Query timeout')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class GenericQueryBuilder {
  private prisma: Db;

  constructor(prisma: Db) {
    this.prisma = prisma;
  }

  /**
   * Format date value for grouping with configurable granularity
   */
  private formatDateForGrouping(
    value: any,
    granularity: 'hour' | 'day' | 'week' | 'month' = 'day',
  ): string {
    if (!value) return 'null';

    try {
      let date: Date;

      if (value instanceof Date) {
        date = value;
      } else if (typeof value === 'string') {
        date = new Date(value);
      } else {
        return String(value);
      }

      if (isNaN(date.getTime())) return 'null';

      switch (granularity) {
        case 'hour':
          return `${date.toISOString().substring(0, 10)} ${String(date.getUTCHours()).padStart(2, '0')}:00`;
        case 'day':
          return date.toISOString().substring(0, 10);
        case 'week': {
          const dayOfWeek = date.getUTCDay();
          const weekStart = new Date(date);
          weekStart.setUTCDate(date.getUTCDate() - dayOfWeek);
          const weekEnd = new Date(weekStart);
          weekEnd.setUTCDate(weekStart.getUTCDate() + 6);
          return `${weekStart.toISOString().substring(0, 10)}_${weekEnd.toISOString().substring(0, 10)}`;
        }
        case 'month':
          return date.toISOString().substring(0, 7);
        default:
          return date.toISOString().substring(0, 10);
      }
    } catch {
      return String(value);
    }
  }

  /**
   * Check if a field is a date/temporal field
   */
  private isDateField(fieldName: string, entityType: string): boolean {
    // Only check metadata for supported entity types
    if (!isSupportedEntityType(entityType)) {
      return fieldName.endsWith('At') || fieldName === 'eta';
    }

    // Convert entity type to Prisma model name
    const modelName = getPrismaModelName(entityType);
    const metadata = getFieldMetadata(modelName, fieldName);
    return metadata?.type === 'DateTime' || (metadata?.type === 'Int' && fieldName.endsWith('At'));
  }

  /**
   * Check if filters contain any date field conditions
   */
  private hasDateFilters(filters: LogicalFilter | undefined, entityType: string): boolean {
    if (!filters) return false;
    return this.hasDateFiltersRecursive(filters, entityType);
  }

  /**
   * Recursively check if LogicalFilter contains date field conditions
   */
  private hasDateFiltersRecursive(filter: LogicalFilter, entityType: string): boolean {
    return filter.conditions.some(condition => {
      if (isLogicalFilter(condition)) {
        return this.hasDateFiltersRecursive(condition, entityType);
      }
      return this.isDateField(condition.field, entityType);
    });
  }

  /**
   * Find the best default date field for an entity.
   * Prefers createdAt, then updatedAt, then any DateTime field.
   */
  private getDefaultDateField(modelName: Prisma.ModelName): string | undefined {
    const fields = getModelFields(modelName);
    if (!fields) return undefined;

    const dateFields = Array.from(fields.values())
      .filter(f => f.type === 'DateTime')
      .map(f => f.name);

    if (dateFields.includes('createdAt')) return 'createdAt';
    if (dateFields.includes('updatedAt')) return 'updatedAt';
    return dateFields[0];
  }

  /**
   * Build a default date filter for the last 3 months
   */
  private getDefaultDateFilter(field: string): FieldCondition {
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    threeMonthsAgo.setUTCHours(0, 0, 0, 0);

    return {
      field,
      operator: 'gte',
      value: threeMonthsAgo.toISOString(),
    };
  }

  /**
   * Get the Prisma model for a given entity type.
   * Uses a whitelist approach to prevent SQL injection via dynamic model access.
   */
  /**
   * The entity's model, as the reads this builder makes on it. Its args are built at run time
   * (field names arrive in the request, checked against ANALYTICS_ENTITIES), so they are plain
   * objects rather than each model's own Prisma input types. The type offers reads only.
   */
  private getModel(entityType: string): ReadDelegate {
    if (!isSupportedEntityType(entityType)) {
      throw new Error(`Unsupported entity type: ${entityType}`);
    }
    const models: Record<AnalyticsQueryEntityType, unknown> = {
      TICKET: this.prisma.ticket,
      USER_WORKLOAD_MAPPING: this.prisma.userWorkloadMapping,
    };
    return models[entityType] as ReadDelegate;
  }

  /**
   * Execute a generic query
   */
  async execute(query: GenericQuery): Promise<QueryResult> {
    const startTime = Date.now();

    try {
      this.assertScalarFields(query);

      if (query.aggregations && query.aggregations.length > 0) {
        return await this.executeAggregation(query);
      }

      return await this.executeFindMany(query);
    } catch (error) {
      return executionFailure('EXECUTION_ERROR', error, startTime);
    }
  }

  /**
   * Every field that becomes a Prisma `select`, `orderBy`, `by` or aggregate key
   * must be a scalar column of the queried model. The tenant ACL only filters the top-level
   * model, so a relation name in any of these would read related rows unfiltered.
   *
   * validateQuery already enforces this; it is repeated here because this is the last point
   * before the request reaches Prisma.
   */
  private assertScalarFields(query: GenericQuery): void {
    if (!isSupportedEntityType(query.entityType)) {
      throw new Error(`Unsupported entity type: ${query.entityType}`);
    }
    const modelName = getPrismaModelName(query.entityType);
    const names = [
      ...(query.select ?? []),
      ...(query.groupBy ?? []),
      ...(query.orderBy ?? []).map(o => o.field),
      ...(query.aggregations ?? []).map(a => a.field),
    ];
    for (const name of names) {
      if (!hasField(modelName, name)) {
        throw new Error(`Field '${name}' is not a column of ${modelName}`);
      }
    }
  }

  /**
   * Execute a findMany query
   */
  private async executeFindMany(query: GenericQuery): Promise<QueryResult> {
    const startTime = Date.now();

    const where = await this.buildWhere(query);

    const select = this.buildSelect(query);

    const orderBy = this.buildOrderBy(query);

    const safeLimit = Math.min(query.limit || 100, MAX_QUERY_LIMIT);

    const model = this.getModel(query.entityType);

    const results = await withTimeout(
      model.findMany({
        where,
        select,
        orderBy,
        take: safeLimit,
        skip: query.offset,
      })
    ) as Record<string, unknown>[];

    const executionTime = Date.now() - startTime;

    return {
      success: true,
      data: results,
      metadata: {
        count: results.length,
        executionTimeMs: executionTime,
      },
    };
  }

  /**
   * Execute an aggregation query
   */
  private async executeAggregation(query: GenericQuery): Promise<QueryResult> {
    const startTime = Date.now();

    try {
      const systemAggregations = query.aggregations || [];

      const where = await this.buildWhere(query);
      const model = this.getModel(query.entityType);

      if (query.groupBy && query.groupBy.length > 0) {
        return this.executeGroupByAggregation(query, systemAggregations, where, startTime);
      }

      // Simple aggregation (no groupBy)
      const result: Record<string, unknown> = {};

      if (systemAggregations.length > 0) {
        const aggregateResult = await withTimeout(
          model.aggregate({
            where,
            ...this.buildAggregateOperations(systemAggregations),
          }),
        ) as Record<string, any>;

        systemAggregations.forEach(agg => {
          const alias = agg.alias || `${agg.function.toLowerCase()}_${agg.field}`;
          result[alias] = aggregateResult[`_${agg.function.toLowerCase()}`]?.[agg.field] || 0;
        });
      }

      const executionTime = Date.now() - startTime;

      return {
        success: true,
        data: [result],
        metadata: {
          count: 1,
          executionTimeMs: executionTime,
        },
      };
    } catch (error) {
      return executionFailure('AGGREGATION_ERROR', error, startTime);
    }
  }

  /**
   * Execute aggregation with GROUP BY
   */
  private async executeGroupByAggregation(
    query: GenericQuery,
    systemAggregations: Aggregation[],
    where: Record<string, unknown>,
    startTime: number
  ): Promise<QueryResult> {
    try {
      const model = this.getModel(query.entityType);
      const groupByFields = query.groupBy!;

      // Native Prisma groupBy, unless a date field is grouped: dates are bucketed by
      // granularity (hour, day, week, month) in memory below.
      if (!groupByFields.some(f => this.isDateField(f, query.entityType))) {
        const groupByResult = await withTimeout(
          model.groupBy({
            by: groupByFields,
            where,
            ...this.buildAggregateOperations(systemAggregations),
          }),
        ) as Record<string, any>[];

        const formatted = groupByResult.map((row: any) => {
          const formattedRow: Record<string, unknown> = {};
          groupByFields.forEach(field => {
            const value = row[field];
            // Format date fields for proper display
            if (this.isDateField(field, query.entityType) || 
                (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value))) {
              formattedRow[field] = this.formatDateForGrouping(value, query.dateGranularity || 'day');
            } else {
              formattedRow[field] = value;
            }
          });
          systemAggregations.forEach(agg => {
            const alias = agg.alias || `${agg.function.toLowerCase()}_${agg.field}`;
            const aggKey = `_${agg.function.toLowerCase()}`;
            formattedRow[alias] = row[aggKey]?.[agg.field] || 0;
          });
          return formattedRow;
        });

        return {
          success: true,
          data: formatted,
          metadata: {
            count: formatted.length,
            executionTimeMs: Date.now() - startTime,
          },
        };
      }

      // A date field is grouped: fetch the rows and bucket them in memory.
      const entityData = await withTimeout(
        model.findMany({
          where,
          select: {
            id: true,
            ...Object.fromEntries(groupByFields.map(field => [field, true])),
          },
          take: MAX_QUERY_LIMIT,
        }),
      ) as Record<string, unknown>[];

      if (entityData.length === 0) {
        return {
          success: true,
          data: [],
          metadata: {
            count: 0,
            executionTimeMs: Date.now() - startTime,
          },
        };
      }

      // Group entities
      const groups = new Map<string, any[]>();
      entityData.forEach((data) => {
        const groupKey = groupByFields.map(field => {
          const fieldValue = data[field];
          if (this.isDateField(field, query.entityType)) {
            const formatted = this.formatDateForGrouping(fieldValue, query.dateGranularity || 'day');
            return formatted;
          }
          return fieldValue ?? 'null';
        }).join('|');
        if (!groups.has(groupKey)) {
          groups.set(groupKey, []);
        }
        groups.get(groupKey)!.push(data);
      });

      // Calculate aggregations per group
      const results: Record<string, unknown>[] = [];
      groups.forEach((entities) => {
        const row: Record<string, unknown> = {};
        
        // Add group by values from first entity
        const firstEntity = entities[0];
        groupByFields.forEach(field => {
          const value = firstEntity[field];
          const isDateFieldCheck = this.isDateField(field, query.entityType);
          const isISOString = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value);

          // Format date fields in response for proper chart display
          // Check both via metadata and by detecting ISO datetime strings
          if (isDateFieldCheck || isISOString) {
            const formatted = this.formatDateForGrouping(value, query.dateGranularity || 'day');
            row[field] = formatted;
          } else {
            row[field] = value;
          }
        });

        // System aggregations
        systemAggregations.forEach(agg => {
          const alias = agg.alias || `${agg.function.toLowerCase()}_${agg.field}`;
          const values = entities.map(e => e[agg.field]).filter(v => v != null);
          
          switch (agg.function) {
            case 'COUNT':
              row[alias] = values.length;
              break;
            case 'SUM':
              row[alias] = values.reduce((sum, v) => sum + (typeof v === 'number' ? v : 0), 0);
              break;
            case 'AVG':
              row[alias] = values.length > 0 
                ? values.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0) / values.length
                : null;
              break;
            case 'MIN':
              row[alias] = values.length > 0 ? Math.min(...values.filter(v => typeof v === 'number')) : null;
              break;
            case 'MAX':
              row[alias] = values.length > 0 ? Math.max(...values.filter(v => typeof v === 'number')) : null;
              break;
          }
        });

        results.push(row);
      });

      // Apply orderBy to results
      if (query.orderBy && query.orderBy.length > 0) {
        results.sort((a, b) => {
          for (const order of query.orderBy!) {
            const aVal = a[order.field];
            const bVal = b[order.field];
            
            if (aVal == null && bVal == null) continue;
            if (aVal == null) return order.direction === 'ASC' ? 1 : -1;
            if (bVal == null) return order.direction === 'ASC' ? -1 : 1;
            
            let comparison = 0;
            if (typeof aVal === 'string' && typeof bVal === 'string') {
              comparison = aVal.localeCompare(bVal);
            } else if (typeof aVal === 'number' && typeof bVal === 'number') {
              comparison = aVal - bVal;
            } else {
              comparison = String(aVal).localeCompare(String(bVal));
            }
            
            if (comparison !== 0) {
              return order.direction === 'ASC' ? comparison : -comparison;
            }
          }
          return 0;
        });
      }

      const executionTime = Date.now() - startTime;

      return {
        success: true,
        data: results,
        metadata: {
          count: results.length,
          executionTimeMs: executionTime,
        },
      };
    } catch (error) {
      return executionFailure('GROUP_BY_AGGREGATION_ERROR', error, startTime);
    }
  }

  /**
   * The full where for a query. Every read of the entity's model goes through here.
   */
  private async buildWhere(query: GenericQuery): Promise<Record<string, unknown>> {
    if (!isSupportedEntityType(query.entityType)) {
      throw new Error(`Unsupported entity type: ${query.entityType}`);
    }
    // projectId only filters models that have the column (also rejected in validateQuery).
    const modelName = getPrismaModelName(query.entityType);
    const scopedQuery = hasField(modelName, 'projectId') ? query : { ...query, projectId: undefined };

    return this.buildFilterWhere(scopedQuery);
  }

  /**
   * Build Prisma where clause from filters
   */
  private async buildFilterWhere(query: GenericQuery): Promise<Record<string, unknown>> {
    const where: Record<string, unknown> = {};

    // Add project filter if provided
    if (query.projectId) {
      where.projectId = query.projectId;
    }

    let effectiveFilters = query.filters;
    if (!effectiveFilters || !this.hasDateFilters(effectiveFilters, query.entityType)) {
      if (isSupportedEntityType(query.entityType)) {
        const modelName = getPrismaModelName(query.entityType);
        const defaultDateField = this.getDefaultDateField(modelName);
        if (defaultDateField) {
          const dateCondition = this.getDefaultDateFilter(defaultDateField);
          if (effectiveFilters) {
            effectiveFilters = {
              operator: 'AND',
              conditions: [effectiveFilters, dateCondition],
            };
          } else {
            effectiveFilters = {
              operator: 'AND',
              conditions: [dateCondition],
            };
          }
        }
      }
    }

    if (!effectiveFilters) {
      return where;
    }

    const logicalWhere = await this.buildLogicalWhere(effectiveFilters, query.entityType);

    if (query.projectId) {
      if (logicalWhere.and) {
        return {
          AND: [
            { projectId: query.projectId },
            ...(logicalWhere.and as Record<string, unknown>[]),
          ],
        };
      }
      if (logicalWhere.or) {
        return {
          AND: [{ projectId: query.projectId }, logicalWhere],
        };
      }
      return { projectId: query.projectId, ...logicalWhere };
    }

    return logicalWhere;
  }

  /**
   * Build where clause from LogicalFilter with AND/OR support
   */
  private async buildLogicalWhere(
    filter: LogicalFilter,
    entityType: string
  ): Promise<Record<string, unknown>> {
    const conditions = await Promise.all(
      filter.conditions.map(async (condition) => {
        if (isLogicalFilter(condition)) {
          return this.buildLogicalWhere(condition, entityType);
        }
        return this.buildFieldConditionPrisma(condition, entityType);
      })
    );

    const validConditions = conditions.filter(
      c => c !== null && c !== undefined && Object.keys(c).length > 0
    ) as Record<string, unknown>[];

    if (validConditions.length === 0) {
      return {};
    }
    const prismaOperator = filter.operator.toUpperCase() as 'AND' | 'OR';

    if (validConditions.length === 1) {
      return validConditions[0];
    }

    return { [prismaOperator]: validConditions };
  }

  /**
   * Build Prisma where clause from a single FieldCondition
   */
  private async buildFieldConditionPrisma(
    condition: FieldCondition,
    entityType: string
  ): Promise<Record<string, unknown>> {
    const { field, operator } = condition;

    if (!isSupportedEntityType(entityType)) {
      return {};
    }
    const modelName = getPrismaModelName(entityType);
    if (!hasField(modelName, field)) {
      return {};
    }

    const fieldMetadata = getFieldMetadata(modelName, field);
    if (!fieldMetadata) {
      return {};
    }

    // Handle isEmpty/isNotEmpty specially based on field type
    if (operator === 'isEmpty') {
      if (fieldMetadata.type === 'DateTime') {
        // For required fields, isEmpty always returns 0 results
        // Use { NOT: { [field]: { not: null } } } which means "NOT (field IS NOT NULL)" = "field IS NULL"
        return fieldMetadata.isRequired ? { NOT: { [field]: { not: null } } } : { [field]: null };
      }
      return { OR: [{ [field]: null }, { [field]: '' }] };
    }

    if (operator === 'isNotEmpty') {
      if (fieldMetadata.type === 'DateTime') {
        // For required fields, isNotEmpty is always true - no filter needed
        return fieldMetadata.isRequired ? {} : { [field]: { not: null } };
      }
      return {
        AND: [
          { [field]: { not: null } },
          { NOT: { [field]: '' } }
        ]
      };
    }

    // Normalize value before processing
    const normalizedValue = normalizeValueForOperator(operator, condition.value);

    if (operator === 'notEquals' && fieldMetadata.type === 'DateTime') {
      const date = this.convertValueForPrismaType(normalizedValue, fieldMetadata.type);
      if (date instanceof Date) {
        return {
          OR: [
            { [field]: { lt: this.getStartOfDay(date) } },
            { [field]: { gt: this.getEndOfDay(date) } }
          ]
        };
      }
      return { [field]: { not: date } };
    }

    const operatorCondition = this.buildOperatorCondition(operator, normalizedValue, fieldMetadata);
    return { [field]: operatorCondition };
  }

  private getStartOfDay(date: Date): Date {
    const normalized = new Date(Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate()
    ));
    normalized.setUTCHours(0, 0, 0, 0);
    return normalized;
  }

  private getEndOfDay(date: Date): Date {
    const normalized = new Date(Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate()
    ));
    normalized.setUTCHours(23, 59, 59, 999);
    return normalized;
  }

  private getStartOfNextDay(date: Date): Date {
    const nextDay = new Date(Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + 1
    ));
    nextDay.setUTCHours(0, 0, 0, 0);
    return nextDay;
  }

  /**
   * Convert a value to the appropriate type based on Prisma field type
   */
  private convertValueForPrismaType(value: any, fieldType: PrismaFieldType): any {
    if (value && typeof value === 'object' && 'id' in value) {
      return value.id;
    }
    if (fieldType === 'DateTime') {
      if (typeof value === 'number') {
        return new Date(value);
      }
      if (typeof value === 'string') {
        return new Date(value);
      }
      return value;
    }
    if (fieldType === 'Int' || fieldType === 'Float' || fieldType === 'BigInt') {
      if (typeof value === 'string') {
        const num = Number(value);
        return isNaN(num) ? value : num;
      }
      return value;
    }
    if (fieldType === 'Boolean') {
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    }
    return value;
  }

  /**
   * Build Prisma condition from operator and value using Prisma types
   */
  private buildOperatorCondition(
    operator: string,
    value: any,
    fieldMetadata: { type: PrismaFieldType }
  ): Record<string, unknown> | any {
    const { type: fieldType } = fieldMetadata;

    switch (operator) {
      case 'equals':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          if (date instanceof Date) {
            // Match the full day
            return { gte: this.getStartOfDay(date), lte: this.getEndOfDay(date) };
          }
          return date;
        }
        return this.convertValueForPrismaType(value, fieldType);
      case 'notEquals':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          return { not: date };
        }
        return { not: this.convertValueForPrismaType(value, fieldType) };
      case 'in': {
        const convertedValue = Array.isArray(value)
          ? value.map(v => this.convertValueForPrismaType(v, fieldType))
          : [this.convertValueForPrismaType(value, fieldType)];
        return { in: convertedValue };
      }
      case 'notIn': {
        const convertedValue = Array.isArray(value)
          ? value.map(v => this.convertValueForPrismaType(v, fieldType))
          : [this.convertValueForPrismaType(value, fieldType)];
        return { notIn: convertedValue };
      }
      case 'contains':
        return { contains: Array.isArray(value) ? value[0] : value };
      case 'startsWith':
        return { startsWith: Array.isArray(value) ? value[0] : value };
      case 'endsWith':
        return { endsWith: Array.isArray(value) ? value[0] : value };
      case 'gt':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          if (date instanceof Date) {
            // Exclude the provided date entirely - use start of next day
            return { gt: this.getStartOfNextDay(date) };
          }
          return { gt: date };
        }
        return { gt: this.convertValueForPrismaType(value, fieldType) };
      case 'gte':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          if (date instanceof Date) {
            return { gte: this.getStartOfDay(date) };
          }
          return { gte: date };
        }
        return { gte: this.convertValueForPrismaType(value, fieldType) };
      case 'lt':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          if (date instanceof Date) {
            return { lt: this.getStartOfDay(date) };
          }
          return { lt: date };
        }
        return { lt: this.convertValueForPrismaType(value, fieldType) };
      case 'lte':
        if (fieldType === 'DateTime') {
          const date = this.convertValueForPrismaType(value, fieldType);
          if (date instanceof Date) {
            return { lte: this.getEndOfDay(date) };
          }
          return { lte: date };
        }
        return { lte: this.convertValueForPrismaType(value, fieldType) };
      case 'between':
        if (Array.isArray(value) && value.length === 2) {
          const startDate = this.convertValueForPrismaType(value[0], fieldType);
          const endDate = this.convertValueForPrismaType(value[1], fieldType);

          if (fieldType === 'DateTime' && startDate instanceof Date && endDate instanceof Date) {
            return { gte: this.getStartOfDay(startDate), lte: this.getEndOfDay(endDate) };
          }

          return {
            gte: startDate,
            lte: endDate,
          };
        }
        return value;
      default:
        return value;
    }
  }

  /**
   * Build Prisma select clause
   */
  private buildSelect(query: GenericQuery): Record<string, boolean> | undefined {
    if (!query.select || query.select.length === 0) {
      return undefined;
    }

    const select: Record<string, boolean> = {};
    select.id = true;
    for (const field of query.select) {
      if (field !== 'id') {
        select[field] = true;
      }
    }

    return select;
  }

  /**
   * Build Prisma orderBy clause
   */
  private buildOrderBy(query: GenericQuery): Record<string, 'asc' | 'desc'>[] | undefined {
    if (!query.orderBy || query.orderBy.length === 0) {
      return undefined;
    }

    return query.orderBy.map(order => ({
      [order.field]: order.direction.toLowerCase() as 'asc' | 'desc',
    }));
  }

  /**
   * Build aggregate operations for Prisma
   */
  private buildAggregateOperations(aggregations: Aggregation[]): Record<string, Record<string, boolean>> {
    const operations: Record<string, Record<string, boolean>> = {};

    for (const agg of aggregations) {
      const key = `_${agg.function.toLowerCase()}`;
      if (!operations[key]) {
        operations[key] = {};
      }
      operations[key][agg.field] = true;
    }

    return operations;
  }
}