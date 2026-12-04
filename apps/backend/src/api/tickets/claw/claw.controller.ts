import { AccessType, api, type UnreadableString } from '@xyne/shared';
import type { z } from 'zod';
import { DeskThreadCanvasController } from '@/controllers/deskThreadCanvasController';
import { createFlowRunPdf } from '@/controllers/flowRunExportController';
import { trackKanbanCounts } from '@/controllers/kanbanTicketController';
import { ReleaseReportController } from '@/controllers/releaseReportController';
import { TicketController } from '@/controllers/ticketController';
import { AnalyticsRepository } from '@/database/repositories/analyticsRepository';
import { ContractError, controller, file } from '@/framework/api';
import { analyticsWorkspace, resourceAccess } from '@/framework/dashboardAccess';
import { AppError } from '@/middleware/errorHandler';
import { backlogFlowGroup, skipFlowGroup } from '@/services/flowCascadeService';
import { getKanbanCounts } from '@/services/tickets/kanbanCountsService';
import { logger } from '@/utils/logger';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Tickets for the Claw MCP (/tickets/claw/...) ───────────────────────────────
// The same logic as the dashboard's /tickets routes (routes/tickets.ts), with the Claw login.
// As on the Express Claw mount: no route ACL; the routes that took `authorize('TICKETS', WRITE)`
// there take the same grant (resourceAccess), workflow-metrics the analytics workspace check.

const tickets = new TicketController();
const releaseReports = new ReleaseReportController();
const deskThreadCanvases = new DeskThreadCanvasController();
const analyticsRepository = new AnalyticsRepository();

/** Changing tickets (tags, Flow groups, release reports) needs the TICKETS write grant. */
const ticketsWrite = { tickets: resourceAccess('TICKETS', AccessType.WRITE) };

/** The first issue's message, as the ticket controller has always answered a bad body. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/** A bad body with the zod issues, as KanbanTicketController and DeskThreadCanvasController answer it. */
const invalidBodyWithDetails = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: 'Invalid request body', details: issues });

// ─── Kanban counts ───────────────────────────────────────────────────────────

const COUNTS_FAILED = { error: 'Failed to fetch Kanban counts' };

/** POST /tickets/claw/kanban/counts: counts per column for the active view, filters and grouping. */
export const clawKanbanCounts = controller(api.tickets.claw.kanbanCounts, { invalidRequest: invalidBodyWithDetails }, async ({ body, user }) => {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    return await getKanbanCounts({ ...body, workspaceId, currentUserId: user?.id });
  } catch (error) {
    logger.error('[KanbanTicketController] Failed to fetch Kanban counts:', error);
    throw new ContractError(500, COUNTS_FAILED);
  }
});

/** POST /tickets/claw/kanban/track-counts: the same counts over the tickets one SDLC track holds. */
export const clawKanbanTrackCounts = controller(
  api.tickets.claw.kanbanTrackCounts,
  { invalidRequest: invalidBodyWithDetails },
  async ({ body, user }) => {
    const workspaceId = user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    try {
      return await trackKanbanCounts(workspaceId, user?.id, body);
    } catch (error) {
      logger.error('[KanbanTicketController] Failed to fetch track Kanban counts:', error);
      throw new ContractError(500, COUNTS_FAILED);
    }
  },
);

// ─── Flow Run report ─────────────────────────────────────────────────────────

/** POST /tickets/claw/flow-run-export/pdf: the rows sent, drawn into a PDF download. */
export const clawFlowRunExportPdf = controller(
  api.tickets.claw.flowRunExportPdf,
  { invalidRequest: () => new ContractError(400, { error: 'Invalid flow run export data' }) },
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

// ─── Boards ──────────────────────────────────────────────────────────────────

/** GET /tickets/claw/my-board-ids */
export const clawMyBoardIds = controller(api.tickets.claw.myBoardIds, async ({ user }) => tickets.myTicketBoardIds(user));

/** GET /tickets/claw/board-fields?boardId= */
export const clawBoardFields = controller(api.tickets.claw.boardFields, { invalidRequest }, async ({ query, user }) =>
  tickets.boardTicketFields(user, query.boardId ?? ''),
);

// ─── Workflow metrics ────────────────────────────────────────────────────────

/** GET /tickets/claw/workflow-metrics: workflow runs by type and status (analyticsRepository.getWorkflowMetrics). */
export const clawWorkflowMetrics = controller(
  api.tickets.claw.workflowMetrics,
  { checks: { workspace: analyticsWorkspace() } },
  async ({ query, user }) => {
    try {
      const data = await analyticsRepository.getWorkflowMetrics({
        timeRange: query.timeRange as string,
        startDate: query.startDate as string,
        endDate: query.endDate as string,
        // The workspace check (analyticsWorkspace) has run.
        workspaceId: user!.workspaceId!,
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
  },
);

// ─── Tags ────────────────────────────────────────────────────────────────────

/** POST /tickets/claw/bulk-tags. A body that is not an object reads as having no `ticketIds`. */
export const clawBulkTags = controller(
  api.tickets.claw.bulkTags,
  {
    checks: ticketsWrite,
    invalidRequest: () => new ContractError(400, { error: 'ticketIds must be a non-empty array of strings' }),
  },
  async ({ body, user }) => tickets.bulkUpdateTicketTags(user, body),
);

/** GET /tickets/claw/:ticketId/latest-email-tags */
export const clawLatestEmailTags = controller(api.tickets.claw.latestEmailTags, async ({ params, user }) =>
  tickets.latestEmailTags(user, params.ticketId),
);

// ─── Flow groups ─────────────────────────────────────────────────────────────
// Refusals are AppErrors, answered by the app's error handler as on Express. Any other failure
// is answered as that handler answered it there: 500 with the error's own message.

async function settleFlowGroup<T>(settle: () => Promise<T>): Promise<T> {
  try {
    return await settle();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError((error instanceof Error && error.message) || 'Internal Server Error', 500);
  }
}

/** POST /tickets/claw/:ticketId/flow-groups/:groupId/backlog */
export const clawFlowGroupBacklog = controller(api.tickets.claw.flowGroupBacklog, { checks: ticketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => backlogFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

/** POST /tickets/claw/:ticketId/flow-groups/:groupId/skip */
export const clawFlowGroupSkip = controller(api.tickets.claw.flowGroupSkip, { checks: ticketsWrite }, async ({ params, user }) =>
  settleFlowGroup(() => skipFlowGroup(tickets.flowGroupAction(user, params.ticketId, params.groupId))),
);

// ─── Attachments ─────────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/attachments/from-conversation */
export const clawAttachmentsFromConversation = controller(
  api.tickets.claw.attachmentsFromConversation,
  { invalidRequest },
  async ({ params, body, user }) => tickets.transferConversationAttachments(user, params.ticketId, body),
);

// ─── Release report ──────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/release-report/publish */
export const clawReleaseReportPublish = controller(api.tickets.claw.releaseReportPublish, { checks: ticketsWrite }, async ({ params, user }) =>
  releaseReports.publishFor(user, params.ticketId),
);

// ─── Merge ───────────────────────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/merge. A body that is not an object reads as having no `targetTicketId`. */
export const clawMerge = controller(
  api.tickets.claw.merge,
  { invalidRequest: () => new ContractError(400, { error: 'targetTicketId is required' }) },
  async ({ params, body, user }) => tickets.mergeTickets(user, params.ticketId, body),
);

/** POST /tickets/claw/:ticketId/unmerge */
export const clawUnmerge = controller(api.tickets.claw.unmerge, async ({ params, user }) => tickets.unmergeTickets(user, params.ticketId));

// ─── Canvas from the thread ──────────────────────────────────────────────────

/** POST /tickets/claw/:ticketId/canvas: starts the canvas agent; answers the new canvas at once. */
export const clawCanvasFromThread = controller(
  api.tickets.claw.canvasFromThread,
  { invalidRequest: invalidBodyWithDetails },
  async ({ params, body, user, headers }) => deskThreadCanvases.createFromThread(user, params.ticketId, body, headers.cookie),
);

// ─── Update ──────────────────────────────────────────────────────────────────

/**
 * The description as it is stored, opened at the write boundary (unwrapForWrite,
 * tickets.description): workspace-DEK ciphertext when claw's call came through the transit
 * proxy, else plaintext.
 */
function storedDescription(description: UnreadableString): string {
  return (unwrapForWrite('tickets', { description }) as { description: string }).description;
}

/** PATCH /tickets/claw/:ticketId: the dashboard's ticket update (applyTicketUpdate), `description` encrypted. */
export const clawUpdateTicket = controller(
  api.tickets.claw.update,
  {
    invalidRequest,
    // The description is stored under the caller's workspace DEK.
    encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
  },
  async ({ params, body, user }) => {
    const { description, ...rest } = body;
    let outcome: { status: number; body: unknown };
    try {
      outcome = await tickets.applyTicketUpdate(user, params.ticketId, {
        ...rest,
        ...(description !== undefined ? { description: storedDescription(description) } : {}),
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('[TicketController] Error updating ticket:', { error: errorMessage, ticketId: params.ticketId, userId: user?.id });
      throw new ContractError(500, { error: 'Internal server error', code: 'INTERNAL_ERROR', message: errorMessage });
    }
    if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
    return outcome.body as { success: true; updated: string[] };
  },
);
