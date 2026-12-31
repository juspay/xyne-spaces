import crypto from 'crypto';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { refuseWebhook, type WebhookVerdict } from '@/middleware/webhookVerdict';

/** GitHub, Bitbucket and Jenkins webhooks: each checks its HMAC-SHA256 signature with its own secret. */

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

class BitbucketWebhookMiddleware {
  private readonly webhookSecret: string;
  private readonly webhookSecretConfigured: boolean;

  constructor() {
    this.webhookSecret = config.bitbucket.webhookSecret || '';
    this.webhookSecretConfigured = this.webhookSecret.trim().length > 0;

    if (!this.webhookSecretConfigured) {
      logger.warn('SCM_WEBHOOK_SECRET is not configured, webhook updates will be rejected');
    }
  }
  
  /**
   * Checks a webhook: `signature` is the X-Hub-Signature header, `body` the request body as the raw
   * parser left it (the exact bytes for a JSON request, else undefined). On success, the parsed
   * JSON payload.
   */
  check = (signature: string | string[] | undefined, body: unknown): WebhookVerdict => {
    try {
      if (!this.webhookSecretConfigured) {
        logger.error('[Bitbucket-Webhook-Validator] Rejecting webhook because SCM_WEBHOOK_SECRET is empty');
        return refuseWebhook(503, 'Service Unavailable', 'Webhook secret is not configured');
      }

      logger.debug('[Webhook-Validator] Bitbucket webhook received');
      if (!signature || typeof signature !== 'string') {
        logger.warn('Missing Bitbucket webhook signature');
        return refuseWebhook(401, 'Unauthorized', 'Missing webhook signature');
      }

      if (!body || !(body instanceof Buffer)) {
        logger.error('Webhook payload is not a raw buffer');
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
        logger.warn('Invalid Bitbucket webhook signature');
        return refuseWebhook(401, 'Unauthorized', 'Invalid webhook signature');
      }
      let payload: unknown;
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch (parseError) {
       logger.error('Failed to parse webhook JSON', parseError);
        return refuseWebhook(400, 'Bad Request', 'Invalid JSON payload');
    }

      return { ok: true, payload };
    } catch (error) {
      logger.error('Webhook verification failed', error);
      return refuseWebhook(401, 'Unauthorized', 'Webhook verification failed');
    }
  };
}

export const bitbucketWebhookMiddleware = new BitbucketWebhookMiddleware();

class JenkinsWebhookMiddleware {
  private readonly webhookSecret: string;
  private readonly webhookSecretConfigured: boolean;

  constructor() {
    this.webhookSecret = config.jenkins.webhookSecret || '';
    this.webhookSecretConfigured = this.webhookSecret.trim().length > 0;

    if (!this.webhookSecretConfigured) {
      logger.warn('JENKINS_WEBHOOK_SECRET is not configured, webhook updates will be rejected');
    }
  }

  /**
   * Checks a webhook: `signature` is the X-Jenkins-Signature header, `body` the request body as the raw
   * parser left it (the exact bytes for a JSON request, else undefined). On success, the parsed
   * JSON payload.
   */
  check = (signature: string | string[] | undefined, body: unknown): WebhookVerdict => {
    try {
      if (!this.webhookSecretConfigured) {
        logger.error('[Jenkins-Webhook-Validator] Rejecting webhook because JENKINS_WEBHOOK_SECRET is empty');
        return refuseWebhook(503, 'Service Unavailable', 'Webhook secret is not configured');
      }

      // Never log the signature or body before verification: both are attacker-supplied, and a
      // logged signature over a known body prefix helps replay.
      logger.debug('[Webhook-Validator] Jenkins webhook received', {
        bodyBytes: body instanceof Buffer ? body.length : undefined,
      });

      if (!signature || typeof signature !== 'string') {
        logger.warn('Missing Jenkins webhook signature');
        return refuseWebhook(401, 'Unauthorized', 'Missing webhook signature');
      }

      // Handle both raw buffer and parsed JSON body
      let rawBody: Buffer;
      if (body instanceof Buffer) {
        rawBody = body;
      } else if (typeof body === 'object') {
        // Body was parsed by express.json(), stringify it
        rawBody = Buffer.from(JSON.stringify(body));
      } else {
        logger.error('Webhook payload is not valid');
        return refuseWebhook(400, 'Bad Request', 'Invalid webhook payload');
      }

      const expectedSignature = crypto
        .createHmac('sha256', this.webhookSecret)
        .update(rawBody)
        .digest('hex');

      if (!crypto.timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(expectedSignature)
      )) {
        logger.warn('Invalid Jenkins webhook signature');
        return refuseWebhook(401, 'Unauthorized', 'Invalid webhook signature');
      }

      let payload: unknown;
      try {
        payload = JSON.parse((body as { toString(encoding: string): string }).toString('utf8'));
      } catch (parseError) {
        logger.error('Failed to parse webhook JSON', parseError);
        return refuseWebhook(400, 'Bad Request', 'Invalid JSON payload');
      }

      return { ok: true, payload };
    } catch (error) {
      logger.error('Jenkins webhook verification failed', error);
      return refuseWebhook(401, 'Unauthorized', 'Webhook verification failed');
    }
  };
}

export const jenkinsWebhookMiddleware = new JenkinsWebhookMiddleware();
