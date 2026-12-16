import type { Response } from 'express';
import { api } from '@xyne/spec';
import { AppIncomingWebhookType } from '@xyne/shared';
import { asService, type TableName } from '@/bypassAcl/base';
import { incomingWebhookSecret, type IncomingWebhookAccess } from '@/apps/access';
import { parseSnsEnvelope } from '@/apps/controllers/amazonSnsWebhookParser';
import { parseGcpPayload } from '@/apps/controllers/gcpWebhookParser';
import { parseHubspotPayload } from '@/apps/controllers/hubspotWebhookParser';
import type { WebhookContext } from '@/apps/controllers/incomingWebhookController';
import { parsePingdomPayload } from '@/apps/controllers/pingdomWebhookParser';
import {
  processAmazonSnsIncoming,
  processGcpIncoming,
  processHubspotIncoming,
  processPingdomIncoming,
  processSentinelIncoming,
  processSlackIncoming,
} from '@/bypassAcl/appServices';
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

type Answer = (res: Response, context: WebhookContext) => Promise<void>;

/** The tables an app webhook's secret check and processing read and write (the installed app's, its channel's). */
const APP_WEBHOOK_TABLES: TableName[] = ['InstalledApps', 'AppIncomingWebhook', 'User', 'ChannelParticipant', 'Channel', 'Conversation', 'Message'];

/**
 * The URL's secret check (incomingWebhookSecret), run in the workspace the URL names: its
 * installed-app and webhook lookups read the database.
 */
function scopedWebhookSecret(expectedType: AppIncomingWebhookType): AccessCheck<IncomingWebhookAccess> {
  const check = incomingWebhookSecret(expectedType);
  return async (input) => {
    const { workspaceId } = input.params as { workspaceId: string };
    return await asService(APP_WEBHOOK_TABLES, `app webhook (${expectedType}): secret check runs in the workspace named in the webhook URL`, 'app-webhook', workspaceId, async () => await check(input));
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
function answerWebhook(access: IncomingWebhookAccess, body: unknown, label: string, answer: Answer) {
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
      await asService(APP_WEBHOOK_TABLES, `app webhook (${label}): runs in the workspace named in the webhook URL`, 'app-webhook', workspaceId, async () => await answer(res, { workspaceId, appId, installedApp, channelId, webhook, body: parsed }));
    } catch (error) {
      logger.error(`[Incoming-Webhook] Error handling ${label}`, { error });
      if (!res.headersSent) res.status(500).send('rollup_error');
    }
  });
}

/** Refuses a body that the provider's parser does not recognise: 400 `invalid_payload`. */
function notRecognised(res: Response, context: WebhookContext, what: string): void {
  logger.warn(`[Incoming-Webhook] Body is not ${what}`, { workspaceId: context.workspaceId, appId: context.appId });
  res.status(400).send('invalid_payload');
}

/** POST /apps/webhooks/sentinel/:workspaceId/:appId/:secret */
export const sentinelWebhook = controller(
  api.apps.webhooks.sentinel,
  { ...jsonOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.SENTINELONE) } },
  async ({ access, body }) => answerWebhook(access.webhook, body, 'SentinelOne webhook', (res, context) => processSentinelIncoming(context, res)),
);

/** POST /apps/webhooks/sns/:workspaceId/:appId/:secret: also the SubscriptionConfirmation handshake. */
export const snsWebhook = controller(
  api.apps.webhooks.sns,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.AMAZON_SNS) } },
  async ({ access, rawBody }) =>
    answerWebhook(access.webhook, rawBody ?? {}, 'Amazon SNS webhook', async (res, context) => {
      const envelope = parseSnsEnvelope(context.body);
      if (!envelope) return notRecognised(res, context, 'an Amazon SNS envelope');
      // No signature check: the encrypted secret in the URL is the only credential here.
      await processAmazonSnsIncoming(context, res, envelope);
    }),
);

/** POST /apps/webhooks/pingdom/:workspaceId/:appId/:secret */
export const pingdomWebhook = controller(
  api.apps.webhooks.pingdom,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.PINGDOM) } },
  async ({ access, rawBody }) =>
    answerWebhook(access.webhook, rawBody ?? {}, 'Pingdom webhook', async (res, context) => {
      const payload = parsePingdomPayload(context.body);
      if (!payload) return notRecognised(res, context, 'a Pingdom check notification');
      await processPingdomIncoming(context, res, payload);
    }),
);

/** POST /apps/webhooks/gcp/:workspaceId/:appId/:secret */
export const gcpWebhook = controller(
  api.apps.webhooks.gcp,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.GCP) } },
  async ({ access, rawBody }) =>
    answerWebhook(access.webhook, rawBody ?? {}, 'GCP Monitoring webhook', async (res, context) => {
      const payload = parseGcpPayload(context.body);
      if (!payload) return notRecognised(res, context, 'a GCP Monitoring incident');
      await processGcpIncoming(context, res, payload);
    }),
);

/** POST /apps/webhooks/hubspot/:workspaceId/:appId/:secret */
export const hubspotWebhook = controller(
  api.apps.webhooks.hubspot,
  { ...textOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.HUBSPOT) } },
  async ({ access, rawBody }) =>
    answerWebhook(access.webhook, rawBody ?? {}, 'HubSpot webhook', async (res, context) => {
      // A batch, not a single notification: one request can carry many CRM change events.
      const events = parseHubspotPayload(context.body);
      if (!events) return notRecognised(res, context, 'a HubSpot event batch');

      // No signature check: the encrypted secret in the URL is the only credential here.
      // Verifying X-HubSpot-Signature-v3 would additionally need the HubSpot app's client secret
      // stored per webhook; the raw body it hashes is this route's `rawBody`.

      // Ack before doing any work: HubSpot treats a response slower than five seconds as a failure
      // and redelivers the whole batch, so posting first would turn one slow write into a retry storm.
      res.status(200).send('ok');
      if (events.length === 0) return;
      try {
        await processHubspotIncoming(context, events);
      } catch (error) {
        // The 200 is already on the wire, so this can only be logged.
        logger.error('[Incoming-Webhook] Error processing HubSpot batch after ack', { eventCount: events.length, error });
      }
    }),
);

/** POST /apps/webhooks/:workspaceId/:appId/:secret: the Slack-style incoming webhook. */
export const incomingWebhook = controller(
  api.apps.webhooks.incoming,
  { ...jsonOptions, checks: { webhook: scopedWebhookSecret(AppIncomingWebhookType.SLACK) } },
  async ({ access, body }) =>
    answerWebhook(access.webhook, body, 'incoming webhook', async (res, context) => {
      logger.info('[INCOMING-WEBHOOK] BODY', { body: context.body });
      await processSlackIncoming(context, res);
    }),
);
