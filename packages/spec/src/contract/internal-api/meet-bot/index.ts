import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ── The Xyne Automatic Meet bot's callbacks (/internal/meet-bot) ──
// apps/meet-bot reports on a session the backend started (services/meetBotService.ts). Cluster-only
// (/internal, not under /api); its login is the controller's: the bot's key (x-meet-bot-key) and
// the session's own callback token (Authorization: Bearer), so a bot can only act on a session it
// was given.

const sessionParams = z.object({ sessionId: z.string().min(1).max(128) });

/** Where the bot is with a meeting. */
export const meetBotSessionStatus = z.enum(['joining', 'waiting_room', 'in_call', 'ended', 'failed']);

/** `/meet-bot`. Key order is the mount order. */
export const meetBot = route('/meet-bot', {
  /**
   * The bot's progress in the meeting, sent again every few seconds; `reason` and `message` say why it
   * ended or failed. `leave` tells the bot to leave the meeting.
   */
  status: {
    method: 'POST',
    path: '/sessions/:sessionId/status',
    params: sessionParams,
    body: z.object({
      status: meetBotSessionStatus,
      reason: z.string().max(64).optional(),
      message: z.string().max(1000).optional(),
    }),
    response: z.object({ success: z.literal(true), leave: z.boolean() }),
  },
  /**
   * Before the bot joins: the call's ticket for the Meet relay, which hears the meeting in the bot's
   * place. Only the relay can open it.
   */
  relay: {
    method: 'POST',
    path: '/sessions/:sessionId/relay',
    params: sessionParams,
    body: z.object({}),
    response: z.object({ success: z.literal(true), ticket: z.string() }),
  },
});
