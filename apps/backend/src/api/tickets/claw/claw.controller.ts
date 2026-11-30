import { api, type UnreadableString } from '@xyne/shared';
import type { z } from 'zod';
import { TicketController } from '@/controllers/ticketController';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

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
