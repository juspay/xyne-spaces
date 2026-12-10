import { api } from '@xyne/spec';
import type { z } from 'zod';
import { DeskThreadCanvasController } from '@/controllers/deskThreadCanvasController';
import { ContractError, controller } from '@/framework/api';
import { routeAcl } from '@/framework/dashboardAccess';

// ─── A canvas from a desk ticket's thread (/tickets/:ticketId/canvas) ────────────

const deskThreadCanvases = new DeskThreadCanvasController();

/**
 * POST /tickets/:ticketId/canvas: starts the canvas agent; answers the new canvas at once. As
 * mounted under /api/tickets: the route ACL (aclMiddleware.checkAccess) after the session.
 */
export const canvasFromThread = controller(
  api.tickets.canvas.fromThread,
  {
    checks: { acl: routeAcl() },
    // A bad body with the zod issues, as DeskThreadCanvasController answered it.
    invalidRequest: (issues: z.core.$ZodIssue[]) => new ContractError(400, { error: 'Invalid request body', details: issues }),
  },
  async ({ params, body, user, headers }) => deskThreadCanvases.createFromThread(user, params.ticketId, body, headers.cookie),
);
