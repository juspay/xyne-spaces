import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ReleaseReportController } from '@/controllers/releaseReportController';
import { controller } from '@/framework/api';
import { resourceAccess, routeAcl } from '@/framework/dashboardAccess';

// ─── A Release or Hotfix ticket's report (/tickets/:ticketId/release-report/...) ─

const releaseReports = new ReleaseReportController();

/**
 * POST /tickets/:ticketId/release-report/publish. As mounted under /api/tickets: the route ACL
 * (aclMiddleware.checkAccess), then the TICKETS write grant (authorize).
 */
export const releaseReportPublish = controller(
  api.tickets.releaseReport.publish,
  { checks: { acl: routeAcl(), tickets: resourceAccess('TICKETS', AccessType.WRITE) } },
  async ({ params, user }) => releaseReports.publishFor(user, params.ticketId),
);
