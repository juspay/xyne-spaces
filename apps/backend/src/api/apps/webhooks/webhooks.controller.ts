import { api } from '@xyne/spec';
import { AppIncomingWebhookType } from '@xyne/shared';
import type { IncomingWebhookAccess } from '@/apps/access';
import { answerAppIncomingWebhook, type AppIncomingWebhookKind, checkIncomingWebhookSecretInWorkspace } from '@/bypassAcl/apiRouteServices';
import { controller, stream, type AccessCheck } from '@/framework/api';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { logger } from '@/utils/logger';


/**
 * Xyne Apps incoming webhooks (apps/routes/apps.ts and incomingWebhookController before). No login:
 * the URL's secret is checked by `incomingWebhookSecret`. Answered as a stream, so every answer is
 * the one Express's `res.send` / `res.json` gave before: plain-text `ok` / `no_text` /
 * `invalid_payload` / `rollup_error`, SentinelOne's 201 JSON, and HubSpot's 200 before processing.
 */

/** The JSON webhooks: body parsed as app.ts parsed it (JSON / urlencoded, 10mb). */
const jsonOptions = { rateLimit: webhookLimiter };

/**
 * The text webhooks: the route's `express.text({ type: '*\/*', limit: '1mb' })`, as raw bytes
 * (Amazon SNS posts JSON as text/plain).
 */
const textOptions = { rateLimit: webhookLimiter, rawBody: { limit: '1mb' } };

/**
 * The URL's secret check (incomingWebhookSecret), run in the workspace the URL names: its
 * installed-app and webhook lookups read the database.
 */
function scopedWebhookSecret(expectedType: AppIncomingWebhookType): AccessCheck<IncomingWebhookAccess> {
  return async (input) => {
    const { workspaceId } = input.params as { workspaceId: string };
    return await checkIncomingWebhookSecretInWorkspace(expectedType, workspaceId, input);
  };
}

/**
 * Parses the body as the controller did (a Buffer or a string is JSON text; anything else is the
 * parsed body). Null when the text is not JSON: a 400 `invalid_payload`.
 */
function parseBody(body: unknown, workspaceId: string, appId: string): unknown {
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    try {
      return JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : body);
    } catch (error) {
      logger.warn('[Incoming-Webhook] Failed to parse text webhook body', { workspaceId, appId, error });
      return null;
    }
  }
  return body;
}

/**
 * One incoming webhook's answer: the secret check's refusal, a body that is not JSON (400
 * `invalid_payload`), or `answer` with the resolved context; anything it throws is a 500
 * `rollup_error` (unless it already answered).
 */
function answerWebhook(access: IncomingWebhookAccess, body: unknown, label: string, kind: AppIncomingWebhookKind) {
  return stream(async (res) => {
    if (!access.ok) {
      res.status(access.status).send(access.body);
      return;
    }
    try {
      const parsed = parseBody(body, access.workspaceId, access.appId);
      if (parsed === null) {
        res.status(400).send('invalid_payload');
        return;
      }
      const { workspaceId, appId, installedApp, channelId, webhook } = access;
      await answerAppIncomingWebhook(kind, label, res, { workspaceId, appId, installedApp, channelId, webhook, body: parsed });
    } catch (error) {
      logger.error(`[Incoming-Webhook] Error handling ${label}`, { error });
      if (!res.headersSent) res.status(500).send('rollup_error');
    }
  });
}

/** POST /apps/webhooks/sentinel/:workspaceId/:appId/:secret */
export const sentinelWebhook = controller(
  api.apps.webhooks.sentinel,
  { ...jsonOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.SENTINELONE) } },
  async ({ access, body }) => answerWebhook(access.webhook, body, 'SentinelOne webhook', 'sentinel'),
);

/** POST /apps/webhooks/sns/:workspaceId/:appId/:secret: also the SubscriptionConfirmation handshake. */
export const snsWebhook = controller(
  api.apps.webhooks.sns,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.AMAZON_SNS) } },
  async ({ access, rawBody }) => answerWebhook(access.webhook, rawBody ?? {}, 'Amazon SNS webhook', 'sns'),
);

/** POST /apps/webhooks/pingdom/:workspaceId/:appId/:secret */
export const pingdomWebhook = controller(
  api.apps.webhooks.pingdom,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.PINGDOM) } },
  async ({ access, rawBody }) => answerWebhook(access.webhook, rawBody ?? {}, 'Pingdom webhook', 'pingdom'),
);

/** POST /apps/webhooks/gcp/:workspaceId/:appId/:secret */
export const gcpWebhook = controller(
  api.apps.webhooks.gcp,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.GCP) } },
  async ({ access, rawBody }) => answerWebhook(access.webhook, rawBody ?? {}, 'GCP Monitoring webhook', 'gcp'),
);

/** POST /apps/webhooks/hubspot/:workspaceId/:appId/:secret */
export const hubspotWebhook = controller(
  api.apps.webhooks.hubspot,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.HUBSPOT) } },
  async ({ access, rawBody }) => answerWebhook(access.webhook, rawBody ?? {}, 'HubSpot webhook', 'hubspot'),
);

/** POST /apps/webhooks/:workspaceId/:appId/:secret: the Slack-style incoming webhook. */
export const incomingWebhook = controller(
  api.apps.webhooks.incoming,
  { ...jsonOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.SLACK) } },
  async ({ access, body }) => answerWebhook(access.webhook, body, 'incoming webhook', 'incoming'),
);
