/**
 * Google Calendar Watch Service
 *
 * Manages Google Calendar push notification channels (webhook watches).
 * Unlike Gmail which supports native Pub/Sub, Calendar only supports
 * `type: "web_hook"` — Google POSTs headers-only to our endpoint when
 * events change.
 *
 * Lifecycle:
 *  1. setupWatchForSource()  — Creates a watch channel (~7 day TTL).
 *  2. renewWatchForSource()  — Called by renewal cron before expiration.
 *  3. stopWatchForSource()   — Stops the channel via channels.stop API.
 */

import { AuthProvider } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { findGoogleCalendarSubscriptionByChannel } from '@/bypassAcl/serviceLayerServices';
import { stopGoogleCalendarChannel, watchGoogleCalendarEvents } from '@/services/googleCalendarApi';
import { runWithScopeParent } from '@/services/scopeContext';
import { repositories } from '@/database/repositories';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import { parseCalendarCredentials } from '@/database/repositories/externalSourceRepository';
import { v4 as uuidv4 } from 'uuid';
import { config } from '@/config/env';

const TAG = '[CALENDAR_SYNC][GOOGLE][WATCH]';

function getWebhookUrl(): string {
  const baseUrl = config.backendUrl || 'http://localhost:3000';
  return `${baseUrl}/api/calendar/webhooks/google-calendar`;
}

export interface WatchSetupResult {
  channelId: string;
  resourceId: string;
  expiration: Date;
}

export class GoogleCalendarWatchService {
  static async setupWatchForSource(sourceId: string): Promise<WatchSetupResult> {
    const source = await repositories.externalSources.findById(sourceId);
    const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);
    if (!credentials) {
      throw new Error(`No active Google calendar credentials found for source ${sourceId}`);
    }
    const email = credentials.email;
    // Through the egress gateway (googleCalendarApi): the channel's ids come back as facts, read
    // under the calendar owner's workspace keys. The token was refreshed (directly) just above.
    const workspaceId = source?.workspaceId;
    if (!workspaceId) {
      throw new Error(`Calendar source ${sourceId} has no workspace`);
    }

    const channelId = uuidv4();
    const channelToken = uuidv4();
    const address = getWebhookUrl();

    logger.info(`${TAG} Setting up calendar watch`, { sourceId, channelId });

    const { resourceId, expiration } = await runWithScopeParent({ kind: 'source', id: sourceId }, () =>
      watchGoogleCalendarEvents({
        accessToken: credentials.accessToken,
        workspaceId,
        channelId,
        address,
        token: channelToken,
        ttlSeconds: '604800',
      }),
    );
    if (!resourceId || !expiration) {
      throw new Error('Missing resourceId or expiration in watch response');
    }

    const expirationMs = Number.parseInt(String(expiration), 10);
    if (!Number.isFinite(expirationMs)) {
      throw new Error(`Invalid Google Calendar watch expiration: ${expiration}`);
    }
    const expirationDate = new Date(expirationMs);

    const existing = source ?? (await repositories.externalSources.findById(sourceId));

    if (existing) {
      const existingCreds = parseCalendarCredentials(existing.credentials);
      if (existing.externalIdentifier && existingCreds?.resourceId) {
        try {
          const { externalIdentifier } = existing;
          const { resourceId: oldResourceId } = existingCreds;
          await runWithScopeParent({ kind: 'source', id: sourceId }, () =>
            stopGoogleCalendarChannel(credentials.accessToken, externalIdentifier, oldResourceId, credentials.workspaceId),
          );
        } catch (err) {
          logger.warn(`${TAG} Failed to stop old channel during setup`, {
            sourceId,
            oldChannelId: existing.externalIdentifier,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    await repositories.externalSources.upsertGoogleCalendarWatch({
      email,
      ownerUserId: credentials.userId,
      channelId,
      resourceId,
      channelToken,
      expiration: expirationDate,
      refreshToken: credentials.refreshToken,
      accessToken: credentials.accessToken,
    });

    logger.info(`${TAG} Calendar watch setup complete`, {
      sourceId,
      channelId,
      resourceId,
      expiration: expirationDate.toISOString(),
    });

    return { channelId, resourceId, expiration: expirationDate };
  }

  static async renewWatchForSource(sourceId: string): Promise<WatchSetupResult> {
    logger.info(`${TAG} Renewing calendar watch`, { sourceId });
    return this.setupWatchForSource(sourceId);
  }

  static async stopWatchForSource(sourceId: string): Promise<void> {
    const subscription = await repositories.externalSources.findById(sourceId);
    if (!subscription?.externalIdentifier) {
      logger.warn(`${TAG} No active watch to stop`, { sourceId });
      return;
    }

    const creds = parseCalendarCredentials(subscription.credentials);
    const resourceId = creds?.resourceId;

    const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);

    if (credentials && resourceId) {
      try {
        const { externalIdentifier } = subscription;
        await runWithScopeParent({ kind: 'source', id: sourceId }, () =>
          stopGoogleCalendarChannel(credentials.accessToken, externalIdentifier, resourceId, credentials.workspaceId),
        );
      } catch (err) {
        logger.warn(`${TAG} Failed to stop channel via API`, {
          sourceId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await repositories.externalSources.revokeGoogleCalendarWatchById(sourceId);

    logger.info(`${TAG} Calendar watch stopped`, { sourceId });
  }

  static async updateSyncStateBySourceId(
    sourceId: string,
    syncToken?: string | null,
    isActive?: boolean
  ): Promise<void> {
    await repositories.externalSources.updateCalendarSyncStateById(sourceId, {
      syncToken,
      isActive,
    });
  }

  /**
   * The subscription for a push channel. A channel id is not tied to a tenant, so the owner is
   * found one workspace at a time and read as the service in the first workspace that has it.
   */
  static async findSubscriptionByChannel(channelId: string) {
    return await findGoogleCalendarSubscriptionByChannel(channelId);
  }
}
