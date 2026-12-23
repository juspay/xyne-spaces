import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Daily brief settings (/daily-brief/config and /settings): dashboard login. ───────────
// The enable flag, the user's own brief instructions (sealed by the browser, plain from mobile), and which
// agent runs the brief. The briefs themselves (latest, history, by-date) are not here.
// The answers are claw-auth's, passed through unwrapped: their shape is claw-auth's to define,
// so the responses stay open (z.unknown()) on purpose, not for lack of a type here.

// ─── The briefs (latest, history, dates, by date) and the switch beacon: dashboard login. ───
// Also claw-auth's answers, passed through unwrapped (see above). Regenerating streams (SSE).

const limit = z.object({ limit: z.string().optional() });

/** A text the browser sealed for the data plane (claw-auth SealedTextInput); claw-auth checks it. */
const sealedTextInput = z.object({
  box: z.object({ keyId: z.string(), epk: z.string(), sealed: z.string() }),
  deviceSignature: z.string(),
  base: z.number().int().min(1).optional(),
});

/** `/daily-brief`: the briefs, their config and settings. Key order is the mount order. */
export const dailyBrief = route('/daily-brief', {
  config: {
    method: 'GET',
    path: '/config',
    response: z.unknown(),
  },
  configSet: {
    method: 'PUT',
    path: '/config',
    body: z.object({
      enabled: z.boolean().optional(),
      instructions: z.union([z.string(), sealedTextInput]).nullable().optional(),
      instructionsEnabled: z.boolean().optional(),
    }),
    response: z.unknown(),
  },
  settings: {
    method: 'GET',
    path: '/settings',
    response: z.unknown(),
  },
  /** Sets the org's brief agent. Admin only: claw-auth answers 403 or 400 and the status is passed through. */
  settingsSet: {
    method: 'PUT',
    path: '/settings',
    body: z.object({ agentSlug: z.string().nullable().optional() }),
    response: z.unknown(),
  },
  latest: { method: 'GET', path: '/latest', response: z.unknown() },
  history: { method: 'GET', path: '/history', query: limit, response: z.unknown() },
  dates: { method: 'GET', path: '/dates', query: limit, response: z.unknown() },
  /** claw-auth's status is passed through (e.g. 400 for a bad date). */
  byDate: {
    method: 'GET',
    path: '/by-date/:date',
    params: z.object({ date: z.string() }),
    response: z.unknown(),
  },
  /** Beacon: the user switched briefs. 204, no body. `source` falls back to `history_menu`. */
  switched: {
    method: 'POST',
    path: '/switched',
    body: z.object({ source: z.unknown().optional() }),
    response: z.null(),
  },
  /**
   * Re-runs and overwrites today's brief, streaming its progress as server-sent events (claw-auth's
   * stream passed through). Its JSON answers are only refusals (401, 500 before the stream starts).
   */
  regenerate: {
    method: 'POST',
    path: '/regenerate',
    response: z.never(),
    stream: true,
  },
});
