import { api } from '@xyne/shared';
import type { z } from 'zod';
import { TicketController } from '@/controllers/ticketController';
import { ContractError, controller } from '@/framework/api';

// ─── Tickets for the Claw MCP (/tickets/claw/...) ───────────────────────────────
// The same logic as the dashboard's /tickets routes (TicketController), with the Claw login.

const tickets = new TicketController();

/** The first issue's message, as the ticket controller has always answered a bad body. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/** GET /tickets/claw/board-fields?boardId= */
export const clawBoardFields = controller(api.tickets.claw.boardFields, { invalidRequest }, async ({ query, user }) =>
  tickets.boardTicketFields(user, query.boardId ?? ''),
);

/** POST /tickets/claw/:ticketId/attachments/from-conversation */
export const clawAttachmentsFromConversation = controller(
  api.tickets.claw.attachmentsFromConversation,
  { invalidRequest },
  async ({ params, body, user }) => tickets.transferConversationAttachments(user, params.ticketId, body),
);
