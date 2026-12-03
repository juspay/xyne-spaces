import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { deskMetricsController } from '@/controllers/deskMetricsController';
import { logger } from '@/utils/logger';

/**
 * Desk metrics across desks. The logic stays in DeskMetricsController: the untyped claw mount
 * (/api/desk-metrics/claw) shares its helpers.
 */

/** GET /desk-metrics/aggregate?channelIds=a,b */
export const aggregateMetrics = controller(api.deskMetrics.aggregate, async (input) => {
  return deskMetricsController.aggregate(input);
});

/**
 * GET /desk-metrics/desks: the dashboard's desk list, DeskMetricsController.desksFor, which the
 * agent-facing GET /desk-metrics/claw/desks also answers with.
 */
export const listDeskMetricsDesks = controller(api.deskMetrics.desks, async ({ user }) => {
  try {
    return await deskMetricsController.desksFor(user);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DeskMetrics] Failed to list desks', { error });
    throw new ContractError(500, { error: 'Failed to list desks' });
  }
});
