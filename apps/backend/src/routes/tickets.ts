import { Router } from 'express';
import { TicketController } from '../controllers/ticketController';
import { uploadMultiple } from '../middleware/upload';
// Disabled (LLM)
// import { validate } from '../middleware/validation';
// Disabled (LLM)
// import { ticketDuplicateCheckSchema } from '../validators/ticketDuplicateValidator';
// import { ticketBoardSuggestionSchema, ticketFieldSuggestionsSchema } from '../validators/ticketBoardValidator';

const router = Router();
const ticketController = new TicketController();

// Note: Authentication and ACL middleware are applied at the app level.
// The dashboard's other /api/tickets routes are typed: src/api/tickets (contracts in api.tickets).

// Create a new ticket
router.post('/', uploadMultiple, ticketController.createTicket);

// Update a ticket (assignee, stage, group, title, description, priority, status, eta)
router.patch('/:ticketId', ticketController.updateTicket);

// Disabled (LLM)
// router.post('/duplicates', validate(ticketDuplicateCheckSchema), ticketController.checkDuplicateTickets);
// router.post('/:ticketId/duplicates/recheck', ticketController.recheckTicketDuplicates);
// router.post('/suggest-board', validate(ticketBoardSuggestionSchema), ticketController.suggestBoard);
// router.post('/suggest-fields', validate(ticketFieldSuggestionsSchema), ticketController.suggestFields);
// router.post('/:ticketId/emails/:emailId/summarize', ticketController.summarizeCallTranscript);

export default router;

/**
 * The Claw app's ticket routes still on Express, mounted by app.ts at /api/tickets/claw after the
 * Claw app login: ticket create only (its description is not encrypted yet). Every other
 * /api/tickets/claw route is typed (src/api/tickets/claw, contracts in api.tickets.claw).
 */
export const clawTicketRoutes = Router();
clawTicketRoutes.post('/', uploadMultiple, ticketController.createTicket);
