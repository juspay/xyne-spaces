import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ─── Xyne Apps incoming webhooks (/apps/webhooks/...): no login ──────────────────────────────────
// The URL's `:secret` is the credential: it must match one of the installed app's active incoming
// webhooks (stored encrypted), of the route's type, whose bot is in the webhook's channel. The
// answers are plain text (`ok`, `no_text`, `invalid_payload`, `rollup_error`), except SentinelOne's
// 201 with the created ticket's JSON, so each controller writes its own answer (`stream`).

const webhookParams = z.object({
  workspaceId: z.string(),
  appId: z.string(),
  secret: z.string(),
});

/** `/apps/webhooks`. Key order is the mount order: the typed routes before the 3-segment Slack one. */
export const webhooks = route('/webhooks', {
  /** POST /apps/webhooks/sentinel/:workspaceId/:appId/:secret: a SentinelOne threat (JSON). */
  sentinel: {
    method: 'POST',
    path: '/sentinel/:workspaceId/:appId/:secret',
    params: webhookParams,
    body: z.unknown(),
    response: z.never(),
    stream: true,
  },
  /**
   * POST /apps/webhooks/sns/:workspaceId/:appId/:secret: an Amazon SNS envelope (notification,
   * SubscriptionConfirmation or UnsubscribeConfirmation). SNS posts JSON as text/plain, so the
   * controller reads the raw body.
   */
  sns: {
    method: 'POST',
    path: '/sns/:workspaceId/:appId/:secret',
    params: webhookParams,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/webhooks/pingdom/:workspaceId/:appId/:secret: a Pingdom check notification (raw body, JSON). */
  pingdom: {
    method: 'POST',
    path: '/pingdom/:workspaceId/:appId/:secret',
    params: webhookParams,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/webhooks/gcp/:workspaceId/:appId/:secret: a GCP Monitoring incident (raw body, JSON). */
  gcp: {
    method: 'POST',
    path: '/gcp/:workspaceId/:appId/:secret',
    params: webhookParams,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/webhooks/hubspot/:workspaceId/:appId/:secret: a HubSpot event batch (raw body, JSON array), acknowledged before it is processed. */
  hubspot: {
    method: 'POST',
    path: '/hubspot/:workspaceId/:appId/:secret',
    params: webhookParams,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/webhooks/:workspaceId/:appId/:secret: a Slack-style incoming webhook (JSON `text` / `blocks` / `attachments`). */
  incoming: {
    method: 'POST',
    path: '/:workspaceId/:appId/:secret',
    params: webhookParams,
    body: z.unknown(),
    response: z.never(),
    stream: true,
  },
});
