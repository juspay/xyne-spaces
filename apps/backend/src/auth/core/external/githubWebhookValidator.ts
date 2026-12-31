import crypto from 'crypto';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { refuseWebhook, type WebhookVerdict } from '@/middleware/webhookVerdict';

class GitHubWebhookMiddleware {
  private readonly webhookSecret: string;
  private readonly webhookSecretConfigured: boolean;

  constructor() {
    this.webhookSecret = config.github?.webhookSecret || '';
    this.webhookSecretConfigured = this.webhookSecret.trim().length > 0;

    if (!this.webhookSecretConfigured) {
      logger.warn('SCM_WEBHOOK_SECRET is not configured, GitHub webhook updates will be rejected');
    }
  }

  /**
   * Checks a GitHub webhook: `signature` is the X-Hub-Signature-256 header, `body` the request
   * body as the raw parser left it (the exact bytes for a JSON request, else undefined). On
   * success, the parsed JSON payload.
   */
  check = (signature: string | string[] | undefined, body: unknown): WebhookVerdict => {
    try {
      if (!this.webhookSecretConfigured) {
        logger.error('[GitHub-Webhook-Validator] Rejecting webhook because SCM_WEBHOOK_SECRET is empty');
        return refuseWebhook(503, 'Service Unavailable', 'Webhook secret is not configured');
      }

      logger.debug('[GitHub-Webhook-Validator] GitHub webhook received');

      if (!signature || typeof signature !== 'string') {
        logger.warn('[GitHub-Webhook-Validator] Missing X-Hub-Signature-256 header');
        return refuseWebhook(401, 'Unauthorized', 'Missing webhook signature');
      }

      if (!body || !(body instanceof Buffer)) {
        logger.error('[GitHub-Webhook-Validator] Webhook payload is not a raw buffer');
        return refuseWebhook(400, 'Bad Request', 'Invalid webhook payload');
      }

      const expectedSignature =
        'sha256=' +
        crypto
          .createHmac('sha256', this.webhookSecret)
          .update(body)
          .digest('hex');

      const signatureBuf = Buffer.from(signature, 'utf8');
      const expectedBuf = Buffer.from(expectedSignature, 'utf8');
      // timingSafeEqual throws on unequal lengths, so check byte length first.
      if (
        signatureBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(signatureBuf, expectedBuf)
      ) {
        logger.warn('[GitHub-Webhook-Validator] Invalid GitHub webhook signature');
        return refuseWebhook(401, 'Unauthorized', 'Invalid webhook signature');
      }

      let payload: unknown;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch (parseError) {
        logger.error('[GitHub-Webhook-Validator] Failed to parse webhook JSON', parseError);
        return refuseWebhook(400, 'Bad Request', 'Invalid JSON payload');
      }

      return { ok: true, payload };
    } catch (error) {
      logger.error('[GitHub-Webhook-Validator] Webhook verification failed', error);
      return refuseWebhook(401, 'Unauthorized', 'Webhook verification failed');
    }
  };
}

export const githubWebhookMiddleware = new GitHubWebhookMiddleware();
