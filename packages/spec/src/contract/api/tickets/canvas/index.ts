import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { claw } from '../claw/index.js';

// ── A canvas from a desk ticket's thread (/tickets/:ticketId/canvas) ──

/** `/tickets/:ticketId/canvas`. Key order is the mount order. */
export const canvas = route('', {
  /**
   * Starts a canvas that an agent fills in from the ticket's thread (its chat, its emails, or both;
   * with `includeMerged`, the threads of tickets merged into it too). Answers the new, still-empty
   * canvas at once: its id only.
   */
  fromThread: {
    method: 'POST',
    path: '/:ticketId/canvas',
    params: z.object({ ticketId: z.string().min(1) }),
    body: claw.canvasFromThread.body,
    response: claw.canvasFromThread.response,
  },
});
