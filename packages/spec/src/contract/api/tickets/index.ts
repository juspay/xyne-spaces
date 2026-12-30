import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw, ticketCreateAnswer, ticketCreateBody, ticketUpdateBody } from './claw/index.js';
import { emails } from './emails/index.js';
import { kanban } from './kanban/index.js';
import { flowRunExport } from './flow-run-export/index.js';
import { workflowMetrics } from './workflow-metrics/index.js';
import { actions } from './actions/index.js';
import { releaseReport } from './release-report/index.js';
import { canvas } from './canvas/index.js';

/**
 * `/tickets`: tickets (`/claw` before `/:ticketId/...`). Key order is the mount order. The
 * dashboard's create and update carry `description` encrypted (tickets.description is encrypted at
 * rest): the client encrypts it under its transit key (manifest rules `POST /tickets` and
 * `POST /tickets/:ticketId`), the encryption service turns it into workspace-DEK ciphertext.
 */
export const tickets = route('/tickets', {
  claw,
  // Literal paths (kanban, flow-run-export, workflow-metrics, the literal actions) before `/:ticketId/...`.
  kanban,
  flowRunExport,
  workflowMetrics,
  actions,
  /**
   * A new ticket (201), JSON or multipart (TicketController.createTicketOutcome); with the header
   * `x-support-ticket: true` an error report, whose channel and board come from config. The answer
   * is the created ticket, passed through whole.
   */
  create: {
    method: 'POST',
    path: '',
    body: ticketCreateBody,
    sourceToDerived: { description: {}, textFields: {} },
    response: ticketCreateAnswer,
  },
  /** A ticket's update (TicketController.applyTicketUpdate): the names of the fields it changed. */
  update: {
    method: 'POST',
    path: '/:ticketId',
    params: z.object({ ticketId: z.string().min(1) }),
    body: ticketUpdateBody,
    sourceToDerived: { description: {}, textFields: {} },
    response: z.object({ success: z.literal(true), updated: z.array(z.string()) }),
  },
  emails,
  releaseReport,
  canvas,
});
