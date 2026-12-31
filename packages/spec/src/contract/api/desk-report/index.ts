import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Desk report (/desk-report/:channelId/...): dashboard login. ─────────────────────────
// The scheduled desk report a Claw agent writes. Reading it: desk-insights viewers; generating
// it: the desk owner or a channel admin. The JSON keeps the old `{ success, ... }` envelope.

const channelId = z.object({ channelId: z.string().min(1, 'channelId is required') });

const reportDate = z.iso.date().optional();

const trigger = { triggeredBy: z.string().nullable(), triggeredByUserId: z.string().nullable() };

const latestReport = z.object({
  status: z.enum(['pending', 'completed', 'failed']),
  /** The `view` route of this API when completed, else null. */
  url: z.string().nullable(),
  generatedAt: z.string(),
  rangeDays: z.number(),
  agentSlug: z.string().nullable(),
  error: z.string().nullable(),
  /** A newer run is in flight. */
  generating: z.boolean(),
  ...trigger,
});

/** `/desk-report`: a desk's latest report, the report itself, and "generate now". Key order is the mount order. */
export const deskReport = route('/desk-report', {
  /** Every desk the caller may read reports for, those with the report turned off included. */
  desks: {
    method: 'GET',
    path: '/desks',
    response: z.object({
      success: z.literal(true),
      desks: z.array(
        z.object({
          channelId: z.string(),
          enabled: z.boolean(),
          lastReportAt: z.string().nullable(),
          generating: z.boolean(),
        }),
      ),
    }),
  },
  latest: {
    method: 'GET',
    path: '/:channelId/latest',
    params: channelId,
    /** `date` alone is one day; with `to`, every day from `date` to `to`. */
    query: z.object({ date: reportDate, to: reportDate, id: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      data: latestReport.nullable(),
      canGenerate: z.boolean(),
      /** `date` and `to` match `createdAt`, when the run began; `generatedAt` is when it finished. */
      reports: z.array(
        z.object({ id: z.string(), createdAt: z.string(), generatedAt: z.string(), ...trigger }),
      ),
    }),
  },
  /**
   * The latest completed report's HTML, written by the controller (`stream`) because it replaces
   * the page's frame headers: the dashboard embeds it in a sandboxed iframe. `download=1` sends it
   * as an attachment.
   */
  view: {
    method: 'GET',
    path: '/:channelId/view',
    params: channelId,
    query: z.object({ download: z.string().optional(), id: z.string().optional() }),
    response: z.never(),
    stream: true,
  },
  /** Starts an agent run. A refusal the caller can act on (no owner, a run in flight) is 200 with `success: false`. */
  generate: {
    method: 'POST',
    path: '/:channelId/generate',
    params: channelId,
    response: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
});
