import { AuthProvider } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { parseCalendarCredentials } from '@/database/repositories/externalSourceRepository';
import { ContractError, controller } from '@/framework/api';
import { pubSubWatchService } from '@/pubsub';
import { enqueueGoogleCalendarManualSync } from '@/queues/googleCalendarSyncQueue';
import { enqueueMicrosoftCalendarManualSync } from '@/queues/microsoftCalendarSyncQueue';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/** Calendar push watch (routes/calendarWatch.ts before): status, set up, disconnect. */

type User = AuthenticatedUser | undefined;

const emailNotFound = () => new ContractError(400, { success: false, error: 'User email not found' });

/** GET /calendar/watch/status */
export const watchStatus = controller(api.calendar.watch.status, async (input) => {
  try {
    const userId = input.user!.id;
    const user = await repositories.users.findById(userId);
    if (!user?.email) throw emailNotFound();
    const provider = user.authProvider === 'GOOGLE' ? 'GOOGLE' : user.authProvider === 'MICROSOFT' ? 'MICROSOFT' : null;
    if (!provider) return { success: true as const, isActive: false, message: 'User has no calendar-capable provider connected' };

    const subscription = await repositories.externalSources.findCalendarSourceByOwner(userId, provider);
    const creds = subscription ? parseCalendarCredentials(subscription.credentials) : null;
    const isActive = subscription?.isActive === true && !!subscription.externalIdentifier;
    return {
      success: true as const,
      isActive,
      provider: user.authProvider,
      expiresAt: creds?.expiration ? new Date(creds.expiration) : null,
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[CALENDAR_SYNC][WATCH][ROUTE] Failed to get watch status:', err);
    throw new ContractError(500, { success: false, error: 'Failed to get watch status' });
  }
});

const PROVIDERS = {
  google: {
    name: 'Google',
    tag: 'GOOGLE',
    authProvider: AuthProvider.GOOGLE,
    source: 'GOOGLE' as const,
    watch: 'google-calendar' as const,
    enqueue: enqueueGoogleCalendarManualSync,
    log: { start: 'Setting up watch for', active: 'Watch active, triggering initial sync', idKey: 'channelId', failed: 'Watch setup failed' },
    done: 'Google Calendar watch setup successfully. Initial sync queued.',
  },
  microsoft: {
    name: 'Microsoft',
    tag: 'MICROSOFT',
    authProvider: AuthProvider.MICROSOFT,
    source: 'MICROSOFT' as const,
    watch: 'microsoft-calendar' as const,
    enqueue: enqueueMicrosoftCalendarManualSync,
    log: {
      start: 'Setting up subscription for',
      active: 'Subscription active, triggering initial sync',
      idKey: 'subscriptionId',
      failed: 'Subscription setup failed',
    },
    done: 'Microsoft Calendar subscription setup successfully. Initial sync queued.',
  },
};

/** Sets up the push watch for the caller's calendar, then queues an initial sync. */
async function setUpWatch(providerKey: keyof typeof PROVIDERS, caller: User) {
  const p = PROVIDERS[providerKey];
  try {
    const userId = caller!.id;
    const user = await repositories.users.findById(userId);
    if (!user?.email) throw emailNotFound();
    if (user.authProvider !== p.authProvider) throw new ContractError(400, { success: false, error: `User is not authenticated with ${p.name}` });

    logger.info(`[CALENDAR_SYNC][${p.tag}][WATCH] ${p.log.start} ${user.email}`);
    const subscription = await repositories.externalSources.findCalendarSourceByOwner(userId, p.source);
    if (!subscription) {
      throw new ContractError(401, { success: false, error: 'calendar_reauth_required', message: `${p.name} Calendar access needs to be reauthorized` });
    }
    const result = await pubSubWatchService.setupSubscription(p.watch, { id: subscription.id, email: subscription.displayName });
    logger.info(`[CALENDAR_SYNC][${p.tag}][WATCH] ${p.log.active}`, { email: user.email, [p.log.idKey]: result.id, expiration: result.expiration });
    await p.enqueue(subscription.id);
    return { success: true as const, message: p.done, expiresAt: result.expiration };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`[CALENDAR_SYNC][${p.tag}][WATCH] ${p.log.failed}: ${message}`);
    throw new ContractError(500, { success: false, error: message });
  }
}

/** POST /calendar/watch/google */
export const watchGoogle = controller(api.calendar.watch.google, async (input) => {
  return setUpWatch('google', input.user);
});

/** POST /calendar/watch/microsoft */
export const watchMicrosoft = controller(api.calendar.watch.microsoft, async (input) => {
  return setUpWatch('microsoft', input.user);
});

/**
 * DELETE /calendar/watch/:provider (google | microsoft): stops the watch and clears the stored
 * OAuth credentials, so reconnecting asks for consent again (picking up any newly added scopes).
 */
export const disconnect = controller(api.calendar.watch.disconnect, async (input) => {
  const { provider } = input.params;
  try {
    const userId = input.user!.id;
    const user = await repositories.users.findById(userId);
    if (!user?.email) throw emailNotFound();
    const p = provider === 'google' ? PROVIDERS.google : provider === 'microsoft' ? PROVIDERS.microsoft : null;
    if (!p) throw new ContractError(400, { success: false, error: 'Invalid provider' });

    const subscription = await repositories.externalSources.findCalendarSourceByOwner(userId, p.source);
    if (subscription) {
      await pubSubWatchService.stopSubscription(p.watch, { id: subscription.id, email: subscription.displayName });
      await repositories.externalSources.disconnectCalendarSource(subscription.id);
    }
    logger.info(`[CALENDAR_SYNC][${p.tag}][WATCH] Disconnected calendar for ${user.email}`);
    return { success: true as const, message: `Calendar ${provider} disconnected` };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`[CALENDAR_SYNC][WATCH][ROUTE] Failed to stop ${provider} watch: ${message}`);
    throw new ContractError(500, { success: false, error: message });
  }
});
