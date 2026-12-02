import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Automation webhook triggers (/automation-webhooks/...): no login; the URL's secret is
// checked against the series' stored one. Refusals are `{ success: false, error }`.

/** `/automation-webhooks`. */
export const automationWebhooks = route('/automation-webhooks', {
  /** Starts a run of the series' active webhook automation with the request's body and headers (202). */
  trigger: {
    method: 'POST',
    path: '/:seriesId/:secret',
    params: z.object({ seriesId: z.string(), secret: z.string() }),
    // Any JSON: a non-object body is read as `{}`; the automation's declared schema checks it.
    body: z.unknown(),
    response: z.object({ success: z.literal(true), executionId: z.string() }),
  },
});
