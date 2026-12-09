import { api, type RouteQuery } from '@xyne/spec';
import { AnalyticsRepository } from '@/database/repositories/analyticsRepository';
import { ContractError, controller } from '@/framework/api';
import { analyticsWorkspace, routeAcl } from '@/framework/dashboardAccess';
import { logger } from '@/utils/logger';

// ─── The tickets dashboard's workflow metrics (/tickets/workflow-metrics) ───────

const analyticsRepository = new AnalyticsRepository();

/**
 * Workflow runs by type and status over the query's time range, in the caller's workspace (the
 * dashboard's GET /tickets/workflow-metrics and Claw's GET /tickets/claw/workflow-metrics).
 */
export async function workflowMetricsAnswer(query: RouteQuery<typeof api.tickets.claw.workflowMetrics>, workspaceId: string) {
  try {
    const data = await analyticsRepository.getWorkflowMetrics({
      timeRange: query.timeRange as string,
      startDate: query.startDate as string,
      endDate: query.endDate as string,
      workspaceId,
    });
    return { success: true as const, data, timestamp: new Date().toISOString() };
  } catch (error) {
    logger.error('Error fetching workflow metrics analytics:', error);
    throw new ContractError(500, {
      success: false,
      error: 'Failed to fetch workflow metrics analytics',
      timestamp: new Date().toISOString(),
    });
  }
}

/**
 * GET /tickets/workflow-metrics. As mounted under /api/tickets: the route ACL
 * (aclMiddleware.checkAccess), then the analytics workspace check (requireWorkspaceContext).
 */
export const workflowMetrics = controller(
  api.tickets.workflowMetrics.get,
  { checks: { acl: routeAcl(), workspace: analyticsWorkspace() } },
  // The workspace check (analyticsWorkspace) has run.
  async ({ query, user }) => workflowMetricsAnswer(query, user!.workspaceId!),
);
