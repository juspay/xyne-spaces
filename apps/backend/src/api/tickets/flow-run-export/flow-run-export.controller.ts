import { api } from '@xyne/spec';
import { createFlowRunPdf } from '@/controllers/flowRunExportController';
import { ContractError, controller, file } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';
import { logger } from '@/utils/logger';

// ─── The dashboard's Flow Run report download (/tickets/flow-run-export/...) ────
// As mounted under /api/tickets: the route ACL (aclMiddleware.checkAccess) after the session.

/** POST /tickets/flow-run-export/pdf: the rows sent, drawn into a PDF download. */
export const flowRunExportPdf = controller(
  api.tickets.flowRunExport.pdf,
  {
    checks: { acl: routeAcl() },
    invalidRequest: () => new ContractError(400, { error: 'Invalid flow run export data' }),
  },
  async ({ body }, reply) => {
    let pdf: Buffer;
    try {
      pdf = await createFlowRunPdf(body.title, body.rows);
    } catch (error) {
      logger.error('[FlowRunExportController] Failed to create PDF', error);
      throw new ContractError(500, { error: 'Failed to create flow run PDF' });
    }
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'attachment; filename="flow-runs.pdf"');
    return file(pdf);
  },
);
