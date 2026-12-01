import { api } from '@xyne/shared';
import { controller } from '@/framework/api';
import { deskMetricsController } from '@/controllers/deskMetricsController';

/** GET /channels/:channelId/metrics: one desk's metrics (logic in DeskMetricsController). */
export const deskMetrics = controller(api.channels.metrics.get, { encryptedResponse: true }, async (input) => {
  return deskMetricsController.metrics(input);
});
