import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { claw, ticketCreateBody, ticketUpdateBody } from './claw/index.js';
import { emails } from './emails/index.js';

/**
 * `/tickets`: tickets (`/claw` before `/:ticketId/...`). Key order is the mount order. The
 * dashboard's create and update carry `description` encrypted (tickets.description is encrypted at
 * rest): the client encrypts it under its transit key (manifest rules `POST /tickets` and
 * `PATCH /tickets/:ticketId`), the encryption service turns it into workspace-DEK ciphertext.
 */
export const tickets = route('/tickets', {
  claw,
  /**
   * A new ticket (201), JSON or multipart (TicketController.createTicketOutcome); with the header
   * `x-support-ticket: true` an error report, whose channel and board come from config. The answer
   * is the created ticket, passed through whole.
   */
  create: {
    method: 'POST',
    path: '',
    body: ticketCreateBody,
    sourceToDerived: { description: {} },
    response: z.record(z.string(), z.unknown()),
  },
  /** A ticket's update (TicketController.applyTicketUpdate): the names of the fields it changed. */
  update: {
    method: 'PATCH',
    path: '/:ticketId',
    params: z.object({ ticketId: z.string().min(1) }),
    body: ticketUpdateBody,
    sourceToDerived: { description: {} },
    response: z.object({ success: z.literal(true), updated: z.array(z.string()) }),
  },
  emails,
});
