import type { IncomingHttpHeaders } from 'node:http';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { bitbucketWebhookService } from '@/services/bitbucketWebhookService';
import { bitbucketWebhookMiddleware } from '@/middleware/bitbucketWebhookValidator';
import { jenkinsWebhookMiddleware } from '@/middleware/jenkinsWebhookValidator';
import { githubWebhookService } from '@/services/githubWebhookService';
import { githubWebhookMiddleware } from '@/middleware/githubWebhookValidator';
import type { WebhookVerdict } from '@/middleware/webhookVerdict';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { handleJenkinsWebhook } from '@/bots/implementations/qa-alert-bot/qa-alert-bot';
import type { BitbucketWebhookEnvelope } from '@/types/bitbucketWebhook';
import { logger } from '@/utils/logger';

/**
 * The SCM and CI webhooks (routes/webhooks.ts before): no login, each checks its sender's HMAC
 * signature over the body exactly as sent. Same answers as before.
 */

/** As app.ts read these bodies: `express.raw({ type: 'application/json' })`, default 100kb limit. */
const options = { rawBody: { limit: '100kb' }, rateLimit: webhookLimiter };

/**
 * The body as `express.raw({ type: 'application/json' })` left it: the bytes of a JSON request,
 * else nothing (the verifiers then refuse it as before).
 */
function jsonBody(headers: Readonly<IncomingHttpHeaders>, rawBody: Buffer | undefined): Buffer | undefined {
  const mediaType = (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json' ? rawBody : undefined;
}

/** The verified payload, or the verifier's refusal thrown. */
function verified(verdict: WebhookVerdict): unknown {
  if (!verdict.ok) throw new ContractError(verdict.status, verdict.body);
  return verdict.payload;
}

async function githubEvent(payload: unknown, eventType: string, workspaceId: string): Promise<Record<string, unknown>> {
  try {
    if (!payload) {
      throw new ContractError(400, {
        success: false,
        error: 'No data provided',
      });
    }

    if (!eventType) {
      logger.warn('[GitHub-Webhook] Missing X-GitHub-Event header');
      throw new ContractError(400, { success: false, error: 'Missing X-GitHub-Event' });
    }

    return await githubWebhookService.handleWebhookEvent(eventType, payload, workspaceId);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[GitHub-Webhook] Error:', error);
    return { success: true, message: 'Acknowledged' };
  }
}

// Legacy address with no workspace, removed: no tenant is knowable there and it only acknowledged.
// /** POST /webhooks/github: a GitHub event (legacy address, without a workspace). */
// export const githubWebhook = controller(api.webhooks.github, options, async (input) => {
//   const payload = verified(githubWebhookMiddleware.check(input.headers['x-hub-signature-256'], jsonBody(input.headers, input.rawBody)));
//   return githubEvent(payload, input.headers['x-github-event'] as string, undefined);
// });

/** POST /webhooks/github/:workspaceId: a GitHub event for a workspace. */
export const githubWorkspaceWebhook = controller(api.webhooks.githubWorkspace, options, async (input) => {
  const payload = verified(githubWebhookMiddleware.check(input.headers['x-hub-signature-256'], jsonBody(input.headers, input.rawBody)));
  return githubEvent(payload, input.headers['x-github-event'] as string, input.params.workspaceId);
});

/** POST /webhooks/bitbucket/:workspaceId: a Bitbucket Server event for a workspace. */
export const bitbucketWebhook = controller(api.webhooks.bitbucket, options, async (input) => {
  const verifiedPayload = verified(bitbucketWebhookMiddleware.check(input.headers['x-hub-signature'], jsonBody(input.headers, input.rawBody)));
  try {
    const payload = verifiedPayload as BitbucketWebhookEnvelope;
    if (!payload) {
      throw new ContractError(400, {
        success: false,
        error: 'No data provided',
      });
    }

    // Require X-Event-Key header
    const eventKey = input.headers['x-event-key'] as string;
    if (!eventKey) {
      logger.warn('[Bitbucket-Webhook] Missing X-Event-Key header');
      throw new ContractError(400, { success: false, error: 'Missing X-Event-Key' });
    }

    // Extract workspaceId from URL path
    const workspaceId = input.params.workspaceId;
    if (!workspaceId) {
      logger.warn('[Bitbucket-Webhook] Missing workspaceId in URL path');
      throw new ContractError(400, { success: false, error: 'Missing workspaceId' });
    }

    payload.eventKey = eventKey;
    payload.receivedAt = new Date().toISOString();

    return await bitbucketWebhookService.handleWebhookEvent(eventKey, payload, workspaceId);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Bitbucket-Webhook] Error:', error);
    return { success: true, message: 'Acknowledged' };
  }
});

/** POST /webhooks/qa-alerts: a Jenkins QA alert, posted to the ticket conversation. */
export const qaAlertsWebhook = controller(api.webhooks.qaAlerts, options, async (input) => {
  const payload = verified(jenkinsWebhookMiddleware.check(input.headers['x-jenkins-signature'], jsonBody(input.headers, input.rawBody)));
  const answer = await handleJenkinsWebhook(payload);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body as ConstructorParameters<typeof ContractError>[1]);
  return answer.body;
});
