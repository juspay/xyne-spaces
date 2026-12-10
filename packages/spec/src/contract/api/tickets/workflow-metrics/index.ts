import { route } from '../../../../core/api-route.js';
import { claw } from '../claw/index.js';

// ── The tickets dashboard's workflow metrics (/tickets/workflow-metrics) ──

/** `/tickets/workflow-metrics`. Key order is the mount order. */
export const workflowMetrics = route('/workflow-metrics', {
  /** Workflow runs by type and status over a time range (`timeRange`, or `startDate`/`endDate`). */
  get: {
    method: 'GET',
    path: '',
    query: claw.workflowMetrics.query,
    response: claw.workflowMetrics.response,
  },
});
