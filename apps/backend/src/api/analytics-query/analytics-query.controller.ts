import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { api, type AnalyticsQuery } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { analyticsAdmin } from '@/api/analytics/analytics.access';
import { ContractError, controller } from '@/framework/api';
import { createQueryService } from '@/services/queryService/queryService';
import { logger } from '@/utils/logger';

/**
 * The analytics query API on the typed framework (a controller per route). The request has been
 * checked against its contract (limits included) and its access checks have run (a workspace, and
 * ANALYTICS admin; no route ACL: it would look for an ANALYTICS-QUERY resource, which does not
 * exist), so a controller only checks the query against the entity's fields, then runs or saves it.
 */

/** Its own read-only client (writes and raw SQL refused), on the read replica when one is configured. */
const queryService = createQueryService(DatabaseClient.getAnalyticsQueryInstance());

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
export const analyticsQueryFields = controller(api.analyticsQuery.fields, { checks: analyticsAdmin }, ({ query }) =>
  orInternalError(async () => ({ success: true as const, data: await queryService.getAvailableFields(query.entityType) })),
);

/**
 * POST /analytics-query/queries: saves a dashboard widget. Writes go through the main client (the
 * analytics client is read-only), whose ACL keeps them in the caller's workspace: an `id` or
 * `dashboardId` of another workspace is refused.
 */
export const analyticsQuerySave = controller(api.analyticsQuery.save, { checks: analyticsAdmin }, ({ body, user }) =>
  orInternalError(async () => {
    if (!user) throw new ContractError(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
    const { query, title, visualType, position, dashboardId } = body;
    await checkAgainstFields(query);

    const prisma = DatabaseClient.getInstance();
    if (dashboardId) {
      const dashboard = await prisma.dashboard.findFirst({ where: { id: dashboardId }, select: { id: true } });
      if (!dashboard) throw new ContractError(404, { error: 'Dashboard not found', code: 'NOT_FOUND' });
    }

    const id = body.id ?? randomUUID();
    const fields = {
      title,
      // visualizationType is kept in the JSON too: the query builder reads it back when editing.
      // The checked query is plain JSON; its optional keys are typed `| undefined`, which Prisma
      // leaves out when it writes the column.
      queryJson: { ...query, visualizationType: visualType } as unknown as Prisma.InputJsonValue,
      targetEntity: query.entityType,
      visualType,
      ...(position !== undefined && { position }),
    };
    const saveQuery = prisma.query.upsert({
      where: { id },
      create: { id, workspaceId: user.workspaceId, createdBy: user.id, ...fields },
      update: fields,
    });

    const mapped =
      !dashboardId ||
      (await prisma.dashboardQueryMapping.findFirst({ where: { dashboardId, queryId: id }, select: { id: true } }));
    if (mapped) {
      await saveQuery;
    } else {
      const sequence = await prisma.dashboardQueryMapping.count({ where: { dashboardId } });
      await prisma.$transaction([
        saveQuery,
        prisma.dashboardQueryMapping.create({
          data: { id: randomUUID(), workspaceId: user.workspaceId, dashboardId, queryId: id, sequence },
        }),
      ]);
    }
    return { success: true as const, id };
  }),
);

/** POST /analytics-query */
export const analyticsQueryRun = controller(api.analyticsQuery.run, { checks: analyticsAdmin }, ({ body }) =>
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
