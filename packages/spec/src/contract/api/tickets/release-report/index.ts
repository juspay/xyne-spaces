import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { claw } from '../claw/index.js';

// ── A Release or Hotfix ticket's report (/tickets/:ticketId/release-report/...) ──
// The answer carries no stored text (the report canvas's title and content stay in the canvas).

/** `/tickets/:ticketId/release-report/...`. Key order is the mount order. */
export const releaseReport = route('', {
  /** Publishes (or updates) the ticket's report canvas and its thread message. */
  publish: {
    method: 'POST',
    path: '/:ticketId/release-report/publish',
    params: z.object({ ticketId: z.string().min(1) }),
    response: claw.releaseReportPublish.response,
  },
});
