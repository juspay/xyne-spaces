import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { deskMetricsController } from '@/controllers/deskMetricsController';

/** GET /channels/:channelId/metrics: one desk's metrics (logic in DeskMetricsController). */
export const deskMetrics = controller(api.channels.metrics.get, async (input) => {
  return deskMetricsController.metrics(input);
});
