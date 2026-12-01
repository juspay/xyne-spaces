import { api, type AnalyticsQuery } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { createQueryService } from '@/services/queryService/queryService';
import { logger } from '@/utils/logger';

/**
 * The analytics query API on the typed framework (a controller per route). The request has been
 * checked against its contract (limits included) and the access checks have run (routes.ts:
 * ANALYTICS admin, then a workspace member who is not a guest), so a controller only checks the
 * query against the entity's fields and runs it.
 */

const queryService = createQueryService(DatabaseClient.getInstance());

/** Logs the failure and answers a bare 500: the error may carry Prisma's view of the schema. */
async function orInternalError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[analytics-query] request failed', { error });
    throw new ContractError(500, { error: 'Internal error', code: 'INTERNAL_ERROR' });
  }
}

/** The query's fields, operators and aggregations against the entity's fields; 400 with every problem found. */
async function checkAgainstFields(query: AnalyticsQuery): Promise<void> {
  const { valid, errors } = await queryService.validateQuery(query);
  if (!valid) throw new ContractError(400, { error: errors.join('; '), code: 'VALIDATION_ERROR' });
}

/** GET /analytics-query/fields */
export const analyticsQueryFields = controller(api.analyticsQuery.fields, ({ query }) =>
  orInternalError(async () => ({ success: true as const, data: await queryService.getAvailableFields(query.entityType) })),
);

/** POST /analytics-query/validate */
export const analyticsQueryValidate = controller(api.analyticsQuery.validate, ({ body }) =>
  orInternalError(async () => {
    await checkAgainstFields(body);
    return { success: true as const, valid: true as const };
  }),
);

/** POST /analytics-query */
export const analyticsQueryRun = controller(api.analyticsQuery.run, ({ body }) =>
  orInternalError(async () => {
    await checkAgainstFields(body);
    const result = await queryService.execute(body);
    if (!result.success) {
      throw new ContractError(400, {
        error: result.error?.message ?? 'Query execution failed',
        code: result.error?.code ?? 'EXECUTION_ERROR',
      });
    }
    return { success: true as const, data: result.data ?? [], ...(result.metadata ? { metadata: result.metadata } : {}) };
  }),
);
