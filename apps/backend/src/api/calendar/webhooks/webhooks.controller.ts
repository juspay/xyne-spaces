import { api } from '@xyne/spec';
import { controller, file, stream, type Reply } from '@/framework/api';
import { logger } from '@/utils/logger';
import { asService } from '@/bypassAcl/base';
import { repositories } from '@/database/repositories';
import { parseCalendarCredentials } from '@/database/repositories/externalSourceRepository';
import { microsoftCalendarSyncQueue } from '@/queues/microsoftCalendarSyncQueue';
import { MicrosoftCalendarSubscriptionService } from '@/services/microsoftCalendarSubscriptionService';
import { googleCalendarSyncQueue } from '@/queues/googleCalendarSyncQueue';
import { GoogleCalendarWatchService } from '@/services/googleCalendarWatchService';
import { redisService } from '@/services/redisService';
import { webhookLimiter } from '@/middleware/rateLimiters';

/**
 * Google Calendar's and Microsoft Graph's calendar push notifications (routes/calendarWebhooks.ts
 * before). No login: each notification is checked against the stored subscription (Google's
 * resource id and channel token, Microsoft's clientState). Plain-text answers, as Express's
 * `res.send` gave them.
 */

const MICROSOFT_TAG = '[CALENDAR_SYNC][MICROSOFT][WEBHOOK]';

/** A plain-text answer, with the Content-Type Express's `res.send(text)` set for it. */
function text(reply: Reply, status: number, contentType: string, body: string) {
  reply.status(status).header('Content-Type', contentType);
  return file(Buffer.from(body, 'utf8'));
}

/** `res.status(202).send('Accepted')`: Express sends a string as HTML. */
const accepted = (reply: Reply) => text(reply, 202, 'text/html; charset=utf-8', 'Accepted');

// ============================================================================
// Microsoft Graph Webhook
// ============================================================================

/** POST /calendar/webhooks/microsoft-calendar */
export const microsoftCalendarWebhook = controller(api.calendar.webhooks.microsoftCalendar, { rateLimit: webhookLimiter, bodyLimit: '100kb' }, async (input, reply) => {
  const validationToken = input.query.validationToken;
  if (validationToken) {
    logger.info(`${MICROSOFT_TAG} Webhook validation (POST)`);
    // `res.type('text/plain').send(token)`: the token, or (a repeated or nested query parameter) its JSON.
    return text(
      reply,
      200,
      'text/plain; charset=utf-8',
      typeof validationToken === 'string' ? validationToken : JSON.stringify(validationToken),
    );
  }

  let payload = input.body as { value?: unknown } | null | undefined;

  if (Buffer.isBuffer(input.body)) {
    const buffer = input.body;
    try {
      const jsonString = buffer.toString('utf-8');
      payload = JSON.parse(jsonString);
    } catch (parseErr) {
      logger.error(`${MICROSOFT_TAG} Failed to parse Buffer payload`, {
        error: parseErr instanceof Error ? parseErr.message : String(parseErr),
        preview: buffer.slice(0, 100).toString('hex'),
      });
      return accepted(reply);
    }
  }

  if (!payload || !Array.isArray(payload.value)) {
    logger.error(`${MICROSOFT_TAG} Invalid notification payload`, {
      bodyType: typeof input.body,
      isBuffer: Buffer.isBuffer(input.body),
      bodyKeys: payload ? Object.keys(payload).slice(0, 10) : 'null',
    });
    return accepted(reply);
  }

  // Processed after the acknowledgement is sent, as before.
  const notifications = payload.value as MicrosoftNotification[];
  setImmediate(() => {
    void (async () => {
      try {
        for (const notification of notifications) {
          await processMicrosoftNotification(notification);
        }
      } catch (error) {
        logger.error(`${MICROSOFT_TAG} Error handling webhook`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });

  return accepted(reply);
});

// ============================================================================
// Microsoft Notification Processing
// ============================================================================

interface MicrosoftNotification {
  subscriptionId?: string;
  clientState?: string;
  changeType?: string;
  resource?: string;
  lifecycleEvent?: string;
  subscriptionExpirationDateTime?: string;
  tenantId?: string;
}

async function processMicrosoftNotification(notification: MicrosoftNotification): Promise<void> {
  try {
    if (notification.lifecycleEvent) {
      await processMicrosoftLifecycleNotification(notification);
      return;
    }

    const { subscriptionId, clientState } = notification;

    if (!subscriptionId) {
      logger.error(`${MICROSOFT_TAG} Notification missing subscriptionId`);
      return;
    }

    const workspaceId =
      await MicrosoftCalendarSubscriptionService.findWorkspaceByMsSubscriptionId(subscriptionId);
    const subscription = workspaceId
      ? await MicrosoftCalendarSubscriptionService.findSubscriptionByMsSubscriptionId(
          subscriptionId,
          workspaceId,
        )
      : null;

    if (!subscription) {
      logger.error(`${MICROSOFT_TAG} No subscription found`, { subscriptionId });
      return;
    }

    const creds = parseCalendarCredentials(subscription.credentials);
    if (creds?.clientState && creds.clientState !== clientState) {
      logger.error(`${MICROSOFT_TAG} ClientState mismatch`, {
        subscriptionId,
        expected: creds.clientState.substring(0, 8) + '...',
        received: clientState?.substring(0, 8) + '...',
      });
      return;
    }

    logger.info(`${MICROSOFT_TAG} Processing notification`, {
      subscriptionId,
      sourceId: subscription.id,
      email: subscription.displayName,
      changeType: notification.changeType,
    });

    await microsoftCalendarSyncQueue.enqueueIncrementalSync(subscription.id);
  } catch (error) {
    logger.error(`${MICROSOFT_TAG} Error processing notification`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function processMicrosoftLifecycleNotification(
  notification: MicrosoftNotification
): Promise<void> {
  const { subscriptionId, lifecycleEvent } = notification;

  logger.info(`${MICROSOFT_TAG} Lifecycle notification`, {
    subscriptionId,
    lifecycleEvent,
  });

  if (!subscriptionId) return;

  const workspaceId =
    await MicrosoftCalendarSubscriptionService.findWorkspaceByMsSubscriptionId(subscriptionId);
  const subscription = workspaceId
    ? await MicrosoftCalendarSubscriptionService.findSubscriptionByMsSubscriptionId(
        subscriptionId,
        workspaceId,
      )
    : null;

  if (!workspaceId || !subscription) {
    logger.warn(`${MICROSOFT_TAG} Lifecycle notification for unknown subscription`, {
      subscriptionId,
    });
    return;
  }

  await asService(
    ['ExternalSource'],
    'microsoft calendar push: handle a lifecycle event in the subscription workspace',
    'microsoft-calendar-webhook',
    workspaceId,
    async () => {
      logger.info(`${MICROSOFT_TAG} Lifecycle subscription resolved`, {
        subscriptionId,
        sourceId: subscription.id,
        email: subscription.displayName,
        lifecycleEvent,
      });

      switch (lifecycleEvent) {
        case 'reauthorizationRequired':
          try {
            await MicrosoftCalendarSubscriptionService.renewSubscriptionForSource(subscription.id);
            logger.info(`${MICROSOFT_TAG} Subscription reauthorized`, {
              email: subscription.displayName,
            });
          } catch (err) {
            logger.error(`${MICROSOFT_TAG} Failed to reauthorize subscription`, {
              email: subscription.displayName,
              error: err,
            });

            await repositories.externalSources.markCalendarError(subscription.id);
          }
          break;

        case 'subscriptionRemoved':
          logger.warn(`${MICROSOFT_TAG} Subscription removed by system`, {
            email: subscription.displayName,
          });

          await repositories.externalSources.markMicrosoftSubscriptionExpired(subscription.id);

          try {
            await MicrosoftCalendarSubscriptionService.createSubscriptionForSource(subscription.id);
            logger.info(`${MICROSOFT_TAG} Subscription recreated`, { email: subscription.displayName });
          } catch (err) {
            logger.error(`${MICROSOFT_TAG} Failed to recreate subscription`, {
              email: subscription.displayName,
              error: err,
            });
          }
          break;

        case 'missed':
          logger.warn(`${MICROSOFT_TAG} Notifications missed, enqueuing incremental sync`, {
            email: subscription.displayName,
          });
          await microsoftCalendarSyncQueue.enqueueIncrementalSync(subscription.id);
          break;

        default:
          logger.warn(`${MICROSOFT_TAG} Unknown lifecycle event`, { lifecycleEvent });
      }
    },
  );
}

// ============================================================================
// Google Calendar Webhook
// ============================================================================

const GOOGLE_TAG = '[CALENDAR_SYNC][GOOGLE][WEBHOOK]';
const GOOGLE_WEBHOOK_COALESCE_WINDOW_SECONDS = 15;
const GOOGLE_WEBHOOK_COALESCED_JOB_DELAY_MS = GOOGLE_WEBHOOK_COALESCE_WINDOW_SECONDS * 1000;

async function shouldEnqueueGoogleSyncImmediately(channelId: string): Promise<boolean> {
  try {
    const redis = redisService.getClient();
    const key = `calendar:webhook:google:${channelId}:sync-coalesce`;
    const result = await redis.set(key, '1', 'EX', GOOGLE_WEBHOOK_COALESCE_WINDOW_SECONDS, 'NX');
    return result === 'OK';
  } catch (err) {
    logger.warn(`${GOOGLE_TAG} Webhook coalescing unavailable, allowing immediate enqueue`, {
      channelId,
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/**
 * POST /calendar/webhooks/google-calendar. Answered as a stream: its refusals are plain-text 4xx
 * and 500 answers, and it acknowledges with 200 `OK` before enqueueing the sync, as before.
 */
export const googleCalendarWebhook = controller(api.calendar.webhooks.googleCalendar, { rateLimit: webhookLimiter, bodyLimit: '100kb' }, async (input) =>
  stream(async (res) => {
      logger.info(`${GOOGLE_TAG} [DEBUG] Webhook HIT`, {
        ip: input.ip,
        headers: {
          'x-goog-channel-id': input.headers['x-goog-channel-id'],
          'x-goog-resource-id': input.headers['x-goog-resource-id'],
          'x-goog-resource-state': input.headers['x-goog-resource-state'],
          'x-goog-message-number': input.headers['x-goog-message-number'],
          hasChannelToken: Boolean(input.headers['x-goog-channel-token']),
        },
        body: input.body,
        url: input.route.path,
        method: input.route.method,
      });

      try {
        const channelId = input.headers['x-goog-channel-id'] as string;
        const resourceId = input.headers['x-goog-resource-id'] as string;
        const resourceState = input.headers['x-goog-resource-state'] as string;
        const messageNumber = input.headers['x-goog-message-number'] as string;
        const channelToken = input.headers['x-goog-channel-token'] as string | undefined;

        logger.info(`${GOOGLE_TAG} Webhook received`, {
          channelId,
          resourceState,
          messageNumber,
        });

        if (!channelId || !resourceId) {
          logger.error(`${GOOGLE_TAG} Missing required headers`, { channelId, resourceId });
          res.status(400).send('Missing required Google Calendar webhook headers');
          return;
        }

        const subscription = await GoogleCalendarWatchService.findSubscriptionByChannel(channelId);

        if (!subscription) {
          logger.error(`${GOOGLE_TAG} No subscription found for channel`, { channelId });
          res.status(404).send('Unknown Google Calendar channel');
          return;
        }

        const creds = parseCalendarCredentials(subscription.credentials);
        if (!creds?.resourceId) {
          logger.error(`${GOOGLE_TAG} Subscription missing stored resource ID`, { channelId });
          res.status(403).send('Invalid Google Calendar channel');
          return;
        }

        if (creds.resourceId !== resourceId) {
          logger.error(`${GOOGLE_TAG} Resource ID mismatch`, {
            channelId,
            expected: creds.resourceId,
            received: resourceId,
          });
          res.status(403).send('Google Calendar resource mismatch');
          return;
        }

        if (creds.channelToken) {
          if (creds.channelToken !== channelToken) {
            logger.error(`${GOOGLE_TAG} Channel token mismatch`, {
              channelId,
              hasToken: Boolean(channelToken),
            });
            res.status(403).send('Google Calendar channel token mismatch');
            return;
          }
        } else {
          logger.warn(`${GOOGLE_TAG} Tokenless webhook accepted via legacy resourceId validation`, {
            channelId,
            email: subscription.displayName,
          });
        }

        res.status(200).send('OK');

        switch (resourceState) {
          case 'sync':
            logger.info(`${GOOGLE_TAG} Sync notification received`, {
              channelId,
              email: subscription.displayName,
            });
            break;

          case 'exists':
          case 'not_exists':
            logger.info(`${GOOGLE_TAG} Event change detected`, {
              channelId,
              email: subscription.displayName,
              resourceState,
            });

            if (await shouldEnqueueGoogleSyncImmediately(channelId)) {
              logger.info(`${GOOGLE_TAG} Enqueuing immediate incremental sync`, {
                channelId,
                sourceId: subscription.id,
              });
              await googleCalendarSyncQueue.enqueueIncrementalSync(subscription.id);
            } else {
              logger.warn(`${GOOGLE_TAG} Webhook burst coalesced`, {
                channelId,
                sourceId: subscription.id,
                delayMs: GOOGLE_WEBHOOK_COALESCED_JOB_DELAY_MS,
              });
              await googleCalendarSyncQueue.enqueueIncrementalSync(subscription.id, {
                delayMs: GOOGLE_WEBHOOK_COALESCED_JOB_DELAY_MS,
                jobIdSuffix: 'coalesced',
              });
            }
            break;

          default:
            logger.warn(`${GOOGLE_TAG} Unknown resource state`, { resourceState, channelId });
        }
      } catch (error) {
        logger.error(`${GOOGLE_TAG} Error handling webhook`, {
          error: error instanceof Error ? error.message : String(error),
        });
        if (!res.headersSent) {
          res.status(500).send('Google Calendar webhook failed');
        }
      }
  }),
);
