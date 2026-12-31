import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { deskMetricsController } from '@/controllers/deskMetricsController';

/** GET /channels/:channelId/metrics: one desk's metrics (logic in DeskMetricsController). */
export const deskMetrics = controller(api.channels.metrics.get, async (input) => {
  return deskMetricsController.metrics(input);
});

/** GET /channels/:channelId/metrics/assignment: the desk's queue view. */
export const deskAssignmentOverview = controller(api.channels.metrics.assignment, async (input) => {
  return deskMetricsController.assignmentOverview(input);
});

/** GET /channels/:channelId/metrics/agent-hours: one day's closes by agent and hour. */
export const deskAgentHours = controller(api.channels.metrics.agentHours, async (input) => {
  return deskMetricsController.agentHours(input);
});
