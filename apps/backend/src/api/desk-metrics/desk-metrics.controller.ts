import { api } from '@xyne/shared';
import { controller } from '@/framework/api';
import { deskMetricsController } from '@/controllers/deskMetricsController';

/**
 * Desk metrics across desks. The logic stays in DeskMetricsController: the untyped claw mount
 * (/api/desk-metrics/claw) shares its helpers.
 */

/** GET /desk-metrics/aggregate?channelIds=a,b */
export const aggregateMetrics = controller(api.deskMetrics.aggregate, { encryptedResponse: true }, async (input) => {
  return deskMetricsController.aggregate(input);
});

