import type { Prisma } from '@prisma/client';
import type { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { AppIncomingWebhookType } from '@xyne/shared';
import { assertWebhookUrlSafe, safeWebhookFetch, SsrfBlockedError } from '@/utils/ssrfGuard';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';

type IncomingWebhookType = AppIncomingWebhookType;
type StoredIncomingWebhook = Prisma.AppIncomingWebhookGetPayload<{}>;

/**
 * What an incoming webhook's handler posts with: the install, channel and webhook the URL's
 * secret opened (apps/access.ts incomingWebhookSecret), and the parsed body. The routes are typed
 * (api/apps/webhooks/webhooks.controller.ts); this keeps the URL builder and the SNS confirmation.
 */
export type WebhookContext = {
  workspaceId: string;
  appId: string;
  installedApp: NonNullable<Awaited<ReturnType<typeof repositories.installedApps.findFirst>>>;
  channelId: string;
  webhook: StoredIncomingWebhook;
  body: unknown;
};

class IncomingWebhookController {
  buildIncomingWebhookUrl = (
    workspaceId: string | undefined,
    installedAppId: string,
    secret: string,
    type: IncomingWebhookType = AppIncomingWebhookType.SLACK,
  ): string => {
    const safeWorkspaceId = workspaceId ?? '';
    if (type === AppIncomingWebhookType.SENTINELONE) {
      return `/api/apps/webhooks/sentinel/${safeWorkspaceId}/${installedAppId}/${secret}`;
    }
    if (type === AppIncomingWebhookType.AMAZON_SNS) {
      return `/api/apps/webhooks/sns/${safeWorkspaceId}/${installedAppId}/${secret}`;
    }
    if (type === AppIncomingWebhookType.PINGDOM) {
      return `/api/apps/webhooks/pingdom/${safeWorkspaceId}/${installedAppId}/${secret}`;
    }
    if (type === AppIncomingWebhookType.GCP) {
      return `/api/apps/webhooks/gcp/${safeWorkspaceId}/${installedAppId}/${secret}`;
    }
    if (type === AppIncomingWebhookType.HUBSPOT) {
      return `/api/apps/webhooks/hubspot/${safeWorkspaceId}/${installedAppId}/${secret}`;
    }

    return `/api/apps/webhooks/${safeWorkspaceId}/${installedAppId}/${secret}`;
  };

  /**
   * Complete the SNS handshake for the "Do Confirmation" button.
   *
   * The submit lands on /api/flow/action, which flowController routes here
   * rather than proxying — an incoming webhook has no outbound webhookUrl to
   * proxy to. The card is left as-is; the renderer toasts on success.
   *
   * Always returns `ack`, so a failure never raises an error toast. Only a 200
   * carries a `message`, and only a message produces a toast — the reason for a
   * failure is logged rather than shown.
   */
  confirmSnsSubscription = async (
    values: Record<string, unknown>,
  ): Promise<{ type: 'ack'; message?: string }> => {
    const subscribeUrl = values['subscribeUrl'];

    if (typeof subscribeUrl !== 'string' || !subscribeUrl) {
      logger.warn('[Incoming-Webhook] SNS confirm called without a SubscribeURL');
      return { type: 'ack' };
    }

    // SSRF guard: this endpoint is authenticated but SubscribeURL is fully
    // attacker-controlled body input. A genuine SNS confirmation URL is always
    // https on sns.<region>.amazonaws.com, so pin the host to that AND run the
    // shared private-range/DNS guard to defeat DNS rebinding. Failures fall
    // through to the standard `ack` (no error toast, reason logged).
    let parsedSubscribeUrl: URL;
    try {
      parsedSubscribeUrl = new URL(subscribeUrl);
    } catch {
      logger.warn('[Incoming-Webhook] SNS confirm rejected: invalid SubscribeURL');
      return { type: 'ack' };
    }
    const isAmazonSnsHost =
      parsedSubscribeUrl.protocol === 'https:' &&
      /^sns\.[a-z0-9-]+\.amazonaws\.com$/i.test(parsedSubscribeUrl.hostname);
    if (!isAmazonSnsHost) {
      logger.warn('[Incoming-Webhook] SNS confirm rejected: SubscribeURL is not an Amazon SNS https host', {
        host: parsedSubscribeUrl.hostname,
      });
      return { type: 'ack' };
    }
    try {
      await assertWebhookUrlSafe(subscribeUrl);
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        logger.warn('[Incoming-Webhook] SNS confirm blocked by SSRF guard', { error: error.message });
        return { type: 'ack' };
      }
      throw error;
    }

    try {
      // Only the status is read. An https URL goes out through the egress gateway (its answer comes
      // back encrypted, unread); an http one, which the gateway never calls, stays direct.
      const viaGateway = isEgressGatewayOn() && new URL(subscribeUrl).protocol === 'https:';
      const response = viaGateway
        ? await sendExternal({
            direct: { url: subscribeUrl, method: 'GET' },
            body: {}, // a GET carries none; the seal takes JSON
            timeoutMs: 15_000,
            operation: 'sns-subscription-confirm',
          })
        : // Pin the connection to the address just validated (rebinding-safe). A redirect would
          // take this somewhere we never intended, so treat one as a failure rather than following it.
          await safeWebhookFetch(subscribeUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15_000) });

      if (response.status === 200) {
        logger.info('[Incoming-Webhook] SNS subscription confirmed');
        return { type: 'ack', message: 'Confirmation done' };
      }

      // 400 usually means the token expired (they last 3 days) or the
      // subscription was already confirmed.
      logger.warn('[Incoming-Webhook] SNS confirmation rejected', { status: response.status });
    } catch (error) {
      logger.error('[Incoming-Webhook] SNS confirmation request failed', { error });
    }

    return { type: 'ack' };
  };
}

export const incomingWebhookController = new IncomingWebhookController();
