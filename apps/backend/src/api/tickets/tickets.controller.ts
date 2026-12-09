import type { Request } from 'express';
import { api, type RouteBody, type RouteResponse } from '@xyne/spec';
import type { z } from 'zod';
import { TicketController } from '@/controllers/ticketController';
import { ContractError, controller, type Reply } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';
import { uploadMultiple } from '@/middleware/upload';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Ticket create and update (/tickets, /tickets/:ticketId) ─────────────────────
// The dashboard's routes, and the answers Claw's twins (api/tickets/claw) share. `description` is
// encrypted on the wire: the encryption service turns the client's (or the apps transit proxy's)
// ciphertext into workspace-DEK ciphertext, stored as it is.

const tickets = new TicketController();

/** A bad body: the first issue's message, as the handler's own 400s answer. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/** The description is stored under the caller's workspace DEK. */
const encryption = { resolveWorkspaceId: async (req: Request) => req.user!.workspaceId };

/** A new ticket (TicketController.createTicketOutcome): the dashboard's POST /tickets and Claw's POST /tickets/claw. */
export async function createTicketAnswer(
  input: {
    user: AuthenticatedUser | undefined;
    body: RouteBody<typeof api.tickets.create>;
    files: Express.Multer.File[] | undefined;
    /** The `x-support-ticket: true` header: an error report, whose channel and board come from config. */
    supportTicket: boolean;
  },
  reply: Reply,
): Promise<RouteResponse<typeof api.tickets.create>> {
  const outcome = await tickets.createTicketOutcome({
    user: input.user,
    body: input.body,
    files: (input.files ?? []).filter((file) => file.fieldname === 'files'),
    supportTicket: input.supportTicket,
  });
  if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
  reply.status(outcome.status);
  return outcome.body as RouteResponse<typeof api.tickets.create>;
}

/** A ticket's update (TicketController.applyTicketUpdate): the dashboard's PATCH /tickets/:ticketId and Claw's twin. */
export async function updateTicketAnswer(
  user: AuthenticatedUser | undefined,
  ticketId: string,
  body: RouteBody<typeof api.tickets.update>,
): Promise<{ success: true; updated: string[] }> {
  let outcome: { status: number; body: unknown };
  try {
    outcome = await tickets.applyTicketUpdate(user, ticketId, body);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('[TicketController] Error updating ticket:', { error: errorMessage, ticketId, userId: user?.id });
    throw new ContractError(500, { error: 'Internal server error', code: 'INTERNAL_ERROR', message: errorMessage });
  }
  if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
  return outcome.body as { success: true; updated: string[] };
}

/** As mounted under /api/tickets: the route ACL (aclMiddleware.checkAccess) after the session. */
const acl = { acl: routeAcl() };

/** POST /tickets: a new ticket, JSON or multipart (`files`). */
export const ticketCreate = controller(
  api.tickets.create,
  { upload: uploadMultiple, encryption, invalidRequest, checks: acl },
  async ({ body, user, files, headers }, reply) =>
    createTicketAnswer({ user, body, files, supportTicket: headers['x-support-ticket'] === 'true' }, reply),
);

/** PATCH /tickets/:ticketId */
export const ticketUpdate = controller(
  api.tickets.update,
  { encryption, invalidRequest, checks: acl },
  async ({ params, body, user }) => updateTicketAnswer(user, params.ticketId, body),
);
