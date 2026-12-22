import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Xyne Colleague (/internal/xyne-colleague): `x-api-key` login, as the transcription agent. ─
// Every route also needs the token of the colleague's session for the call (`x-agent-session`), else 403.
// The colleague's LiveKit worker (python-agent colleague/) and its claw agent, for the call named
// in the URL: one agent conversation per call, which the agent runs as itself whoever spoke. A
// call that is missing is 404 `{ success: false, error }`, one that is not live 409.

const callId = z.object({ callId: z.string() });

/** `/xyne-colleague/:callId/...`. Key order is the mount order. */
export const xyneColleague = route('/xyne-colleague', {
  /**
   * The colleague's prompts as a claw admin set them in claw-auth, loaded as the worker joins (the
   * call need not be live). A null prompt is the worker's built-in one; 503 when claw-auth fails.
   */
  config: {
    method: 'GET',
    path: '/:callId/config',
    params: callId,
    response: z.object({
      success: z.literal(true),
      config: z.object({ voicePrompt: z.string().nullable(), routerPrompt: z.string().nullable() }),
    }),
  },
  /**
   * One turn, as server-sent events: claw-auth's `started`/`text`/`label`/`tool`/`done`/`error`
   * frames, relayed. A turn while one runs steers it. `context` is background for the run (the
   * call so far as the colleague heard it), sent with the worker's first turn.
   */
  turn: {
    method: 'POST',
    path: '/:callId/turn',
    params: callId,
    body: z.object({ text: z.string().trim().min(1).max(4000), context: z.string().max(40_000).optional() }),
    stream: true,
    response: z.never(),
  },
  /** Stops the run in hand. */
  stop: {
    method: 'POST',
    path: '/:callId/stop',
    params: callId,
    response: z.object({ success: z.literal(true), cancelled: z.number() }),
  },
  /** Clears the colleague's memory: its next turn starts a new agent conversation. */
  reset: {
    method: 'POST',
    path: '/:callId/reset',
    params: callId,
    response: z.object({ success: z.literal(true), generation: z.string() }),
  },
});
