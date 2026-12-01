import { Router } from 'express';
import { dependencyController } from '@/controllers/dependencyController';
import { AccessType } from '@xyne/shared';
import { TicketController } from '../controllers/ticketController';
import { AnalyticsController } from '../controllers/analyticsController';
import { KanbanTicketController } from '../controllers/kanbanTicketController';
import { uploadMultiple } from '../middleware/upload';
// Disabled (LLM)
// import { validate } from '../middleware/validation';
// Disabled (LLM)
// import { ticketDuplicateCheckSchema } from '../validators/ticketDuplicateValidator';
// import { ticketBoardSuggestionSchema, ticketFieldSuggestionsSchema } from '../validators/ticketBoardValidator';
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
router.post('/kanban/counts', kanbanTicketController.getCounts);
router.post('/kanban/track-counts', kanbanTicketController.getTrackCounts);
router.post('/flow-run-export/pdf', flowRunExportController.exportPdf);
router.get('/my-board-ids', ticketController.getMyTicketBoardIds);
router.get('/board-fields', ticketController.getBoardTicketFields);

// Batch reads are deliberately separate from raw Zero mapping rows (restricted endpoint redaction).
router.post('/dependencies/read', dependencyController.read);
router.post('/dependencies/:dependencyId/nudge', dependencyController.nudge);
router.post('/dependencies/preview-move', dependencyController.previewMove);
router.post('/dependencies/filter-ids', dependencyController.filterIds);
router.post('/:ticketId/sub-tickets/cancel-open', authorize('TICKETS', AccessType.WRITE), dependencyController.cancelOpenSubTickets);
router.post('/dependencies', authorize('TICKETS', AccessType.WRITE), dependencyController.create);
router.patch('/dependencies/:dependencyId', authorize('TICKETS', AccessType.WRITE), dependencyController.update);
router.delete('/dependencies/:dependencyId', authorize('TICKETS', AccessType.WRITE), dependencyController.remove);
router.post('/dependencies/:dependencyId/satisfy', authorize('TICKETS', AccessType.WRITE), dependencyController.satisfy);
router.patch('/sub-ticket-gating/:mappingId', authorize('TICKETS', AccessType.WRITE), dependencyController.updateChild);

// Create a new ticket
router.post('/', uploadMultiple, ticketController.createTicket);
router.post(
  '/:ticketId/flow-groups/:groupId/backlog',
  authorize('TICKETS', AccessType.WRITE),
  ticketController.backlogFlowGroup,
);
router.post(
  '/:ticketId/flow-groups/:groupId/skip',
  authorize('TICKETS', AccessType.WRITE),
  ticketController.skipFlowGroup,
);
// Bulk add/remove tags across many tickets in one request (additive semantics)
router.post(
  '/bulk-tags',
  authorize('TICKETS', AccessType.WRITE),
  ticketController.bulkUpdateTags,
);

// Update a ticket (assignee, stage, group, title, description, priority, status, eta)
router.patch('/:ticketId', ticketController.updateTicket);

// Workflow metrics for tickets dashboard
router.get('/workflow-metrics', analyticsAuthMiddleware.requireWorkspaceContext, analyticsController.getWorkflowMetrics);
// Disabled (LLM)
// router.post('/duplicates', validate(ticketDuplicateCheckSchema), ticketController.checkDuplicateTickets);
// router.post('/:ticketId/duplicates/recheck', ticketController.recheckTicketDuplicates);
// router.post('/suggest-board', validate(ticketBoardSuggestionSchema), ticketController.suggestBoard);
// router.post('/suggest-fields', validate(ticketFieldSuggestionsSchema), ticketController.suggestFields);

// Active tags for the ticket's latest reply, grouped by category with configured color
router.get('/:ticketId/latest-email-tags', ticketController.getLatestEmailTags);

router.post('/:ticketId/attachments/from-conversation', ticketController.addAttachmentsFromConversation);

// Ozonetel call recording → transcript attachment (manual trigger from the call thread)
router.post('/:ticketId/emails/:emailId/transcribe', ticketController.transcribeCallRecording);
// Disabled (LLM)
// router.post('/:ticketId/emails/:emailId/summarize', ticketController.summarizeCallTranscript);

router.post(
  '/:ticketId/release-report/publish',
  authorize('TICKETS', AccessType.WRITE),
  releaseReportController.publish,
);

router.post('/:ticketId/merge', ticketController.mergeTicket);
router.post('/:ticketId/unmerge', ticketController.unmergeTicket);

// Desk: synthesize the ticket's chat/email thread into a canvas
router.post('/:ticketId/canvas', deskThreadCanvasController.createCanvasFromThread);

export default router;
