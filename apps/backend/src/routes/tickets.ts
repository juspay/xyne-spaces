import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { TicketController } from '../controllers/ticketController';
import { AnalyticsController } from '../controllers/analyticsController';
import { KanbanTicketController } from '../controllers/kanbanTicketController';
import { uploadMultiple } from '../middleware/upload';
import { validate } from '../middleware/validation';
import { ticketDuplicateCheckSchema } from '../validators/ticketDuplicateValidator';
import { ticketBoardSuggestionSchema, ticketFieldSuggestionsSchema } from '../validators/ticketBoardValidator';
import { ReleaseReportController } from '@/controllers/releaseReportController';
import { DeskThreadCanvasController } from '@/controllers/deskThreadCanvasController';
import { authorize } from '@/middleware/authorize';
import { analyticsAuthMiddleware } from '@/middleware/analyticsAuth';
import { FlowRunExportController } from '@/controllers/flowRunExportController';

const router = Router();
const ticketController = new TicketController();
const analyticsController = new AnalyticsController();
const kanbanTicketController = new KanbanTicketController();
const releaseReportController = new ReleaseReportController();
const flowRunExportController = new FlowRunExportController();
const deskThreadCanvasController = new DeskThreadCanvasController();

// Note: Authentication and ACL middleware are applied at the app level

// Kanban board counts grouped by the active view, filters, and group-by mode
router.post('/kanban/counts', trackHttpHandler(kanbanTicketController.getCounts));
router.post('/kanban/track-counts', trackHttpHandler(kanbanTicketController.getTrackCounts));
router.post('/flow-run-export/pdf', trackHttpHandler(flowRunExportController.exportPdf));
router.get('/my-board-ids', trackHttpHandler(ticketController.getMyTicketBoardIds));
router.get('/board-fields', trackHttpHandler(ticketController.getBoardTicketFields));

// Create a new ticket
router.post('/', trackHttpHandler(uploadMultiple), trackHttpHandler(ticketController.createTicket));
router.post(
  '/:ticketId/flow-groups/:groupId/backlog',
  authorize('TICKETS', AccessType.WRITE),
  trackHttpHandler(ticketController.backlogFlowGroup),
);
router.post(
  '/:ticketId/flow-groups/:groupId/skip',
  authorize('TICKETS', AccessType.WRITE),
  trackHttpHandler(ticketController.skipFlowGroup),
);
// Bulk add/remove tags across many tickets in one request (additive semantics)
router.post(
  '/bulk-tags',
  authorize('TICKETS', AccessType.WRITE),
  trackHttpHandler(ticketController.bulkUpdateTags),
);

// Update a ticket (assignee, stage, group, title, description, priority, status, eta)
router.patch('/:ticketId', trackHttpHandler(ticketController.updateTicket));

// Workflow metrics for tickets dashboard
router.get('/workflow-metrics', trackHttpHandler(analyticsAuthMiddleware.requireWorkspaceContext), trackHttpHandler(analyticsController.getWorkflowMetrics));
router.post('/duplicates', validate(ticketDuplicateCheckSchema), trackHttpHandler(ticketController.checkDuplicateTickets));
router.post('/:ticketId/duplicates/recheck', trackHttpHandler(ticketController.recheckTicketDuplicates));
router.post('/suggest-board', validate(ticketBoardSuggestionSchema), trackHttpHandler(ticketController.suggestBoard));
router.post('/suggest-fields', validate(ticketFieldSuggestionsSchema), trackHttpHandler(ticketController.suggestFields));

// Active tags for the ticket's latest reply, grouped by category with configured color
router.get('/:ticketId/latest-email-tags', trackHttpHandler(ticketController.getLatestEmailTags));

router.post('/:ticketId/attachments/from-conversation', trackHttpHandler(ticketController.addAttachmentsFromConversation));

// Ozonetel call recording → transcript attachment (manual trigger from the call thread)
router.post('/:ticketId/emails/:emailId/summarize', trackHttpHandler(ticketController.summarizeCallTranscript));

router.post(
  '/:ticketId/release-report/publish',
  authorize('TICKETS', AccessType.WRITE),
  trackHttpHandler(releaseReportController.publish),
);

router.post('/:ticketId/merge', trackHttpHandler(ticketController.mergeTicket));
router.post('/:ticketId/unmerge', trackHttpHandler(ticketController.unmergeTicket));

// Desk: synthesize the ticket's chat/email thread into a canvas
router.post('/:ticketId/canvas', trackHttpHandler(deskThreadCanvasController.createCanvasFromThread));

export default router;
