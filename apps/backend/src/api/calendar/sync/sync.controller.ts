import { AuthProvider, CallOrigin } from '@xyne/shared';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { USER_PREFERENCE_NOTIFICATION_DEFAULTS } from '@/constants/userPreferenceDefaults';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { parseCalendarCredentials } from '@/database/repositories/externalSourceRepository';
import { ContractError, controller } from '@/framework/api';
import { pubSubWatchService } from '@/pubsub';
import { enqueueGoogleCalendarManualSync } from '@/queues/googleCalendarSyncQueue';
import { enqueueMicrosoftCalendarManualSync } from '@/queues/microsoftCalendarSyncQueue';
import { MeetBotError, meetBotService } from '@/services/meetBotService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/**
 * Manual calendar sync (routes/calendarSync.ts before). These only enqueue: every write into the
 * calls table happens in the worker process (ENABLE_CALENDAR_SYNC_WORKER), so an environment whose
 * API is deployed but whose worker is not (pre-prod) never creates calendar rows of its own.
 */

type User = AuthenticatedUser | undefined;

function isCalendarAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /insufficient authentication scopes|insufficient.*scope|invalid_grant|unauthorized_client|no active .*session|no active .*calendar/i.test(message);
}

function hasCalendarRefreshToken(subscription: { credentials?: string } | null | undefined): boolean {
  if (!subscription?.credentials) return false;
  return !!parseCalendarCredentials(subscription.credentials)?.refreshToken;
}

const reauthorizationRequired = (provider: 'Google' | 'Microsoft') =>
  new ContractError(500, { success: false, error: 'calendar_reauth_required', message: `${provider} Calendar access needs to be reauthorized` });

/** GET /calendar/sync/provider: the caller's auth provider, which decides the calendar. */
export const calendarProvider = controller(api.calendar.sync.provider, async (input) => {
  try {
    const user = await repositories.users.findById(input.user!.id);
    return { success: true as const, provider: user?.authProvider ?? null };
  } catch (err) {
    logger.error('[CALENDAR_SYNC][ROUTE] Failed to get provider:', err);
    throw new ContractError(500, { success: false, error: 'Failed to determine calendar provider' });
  }
});

const PROVIDERS = {
  google: {
    name: 'Google' as const,
    tag: 'GOOGLE',
    authProvider: AuthProvider.GOOGLE,
    source: 'GOOGLE' as const,
    watch: 'google-calendar' as const,
    enqueue: enqueueGoogleCalendarManualSync,
    log: {
      notActive: 'Watch not active, setting up watch for',
      created: 'Watch setup complete',
      idKey: 'channelId',
      fallback: 'Watch setup failed, continuing with manual sync only',
      active: 'Watch already active for',
    },
  },
  microsoft: {
    name: 'Microsoft' as const,
    tag: 'MICROSOFT',
    authProvider: AuthProvider.MICROSOFT,
    source: 'MICROSOFT' as const,
    watch: 'microsoft-calendar' as const,
    enqueue: enqueueMicrosoftCalendarManualSync,
    log: {
      notActive: 'Subscription not active, creating for',
      created: 'Subscription created',
      idKey: 'subscriptionId',
      fallback: 'Subscription creation failed, continuing with manual sync only',
      active: 'Subscription already active for',
    },
  },
};

/**
 * Queues a manual sync of the caller's calendar. Sets up the push watch first when it is not
 * active; a watch that fails for a reason other than auth still lets the manual sync run.
 */
async function manualSync(providerKey: keyof typeof PROVIDERS, caller: User) {
  const p = PROVIDERS[providerKey];
  const userId = caller!.id;
  try {
    const user = await repositories.users.findById(userId);
    if (!user?.email) throw new ContractError(400, { success: false, error: 'User email not found' });
    if (user.authProvider !== p.authProvider) throw new ContractError(400, { success: false, error: `User is not authenticated with ${p.name}` });

    logger.info(`[CALENDAR_SYNC][${p.tag}][ROUTE] Manual sync triggered by user ${userId} (${user.email})`);
    const subscription = await repositories.externalSources.findCalendarSourceByOwner(userId, p.source);
    if (!subscription || !hasCalendarRefreshToken(subscription)) {
      logger.warn(`[CALENDAR_SYNC][${p.tag}][ROUTE] Reauthorization required: missing calendar credentials`, { email: user.email });
      throw reauthorizationRequired(p.name);
    }

    const isWatchActive = subscription.isActive === true && !!subscription.externalIdentifier;
    if (!isWatchActive) {
      logger.info(`[CALENDAR_SYNC][${p.tag}][ROUTE] ${p.log.notActive} ${user.email}`);
      try {
        const watchResult = await pubSubWatchService.setupSubscription(p.watch, { id: subscription.id, email: subscription.displayName });
        logger.info(`[CALENDAR_SYNC][${p.tag}][ROUTE] ${p.log.created}`, {
          email: user.email,
          [p.log.idKey]: watchResult.id,
          expiration: watchResult.expiration,
        });
      } catch (watchErr) {
        const error = watchErr instanceof Error ? watchErr.message : String(watchErr);
        if (isCalendarAuthError(watchErr)) {
          logger.warn(`[CALENDAR_SYNC][${p.tag}][ROUTE] Reauthorization required`, { email: user.email, error });
          throw reauthorizationRequired(p.name);
        }
        logger.warn(`[CALENDAR_SYNC][${p.tag}][ROUTE] ${p.log.fallback}`, { email: user.email, error });
      }
    } else {
      logger.info(`[CALENDAR_SYNC][${p.tag}][ROUTE] ${p.log.active} ${user.email}`);
    }

    await p.enqueue(subscription.id);
    logger.info(`[CALENDAR_SYNC][${p.tag}][ROUTE] Manual sync queued`, { sourceId: subscription.id, userId, email: user.email });
    return { success: true as const, message: `${p.name} Calendar sync started` };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const raw = err instanceof Error ? err.message : String(err);
    logger.error(`[CALENDAR_SYNC][${p.tag}][ROUTE] Manual sync failed for user ${userId}: ${raw}`);
    throw new ContractError(500, { success: false, error: raw });
  }
}

/** POST /calendar/sync/google */
export const syncGoogle = controller(api.calendar.sync.google, async (input) => {
  return manualSync('google', input.user);
});

/** POST /calendar/sync/microsoft */
export const syncMicrosoft = controller(api.calendar.sync.microsoft, async (input) => {
  return manualSync('microsoft', input.user);
});

const CALENDAR_NOT_CONNECTED_MESSAGE = 'Please sync your calendar first';

/** The user has a live Google Calendar connection: what the Meet transcript worker reads with. */
async function hasGoogleCalendarConnection(userId: string): Promise<boolean> {
  const source = await repositories.externalSources.findCalendarSourceByOwner(userId, 'GOOGLE');
  return source?.isActive === true && hasCalendarRefreshToken(source);
}

/** GET /calendar/sync/meet-transcripts: the caller's "Google Meet transcripts" setting (services/meetTranscriptService.ts). */
export const meetTranscripts = controller(api.calendar.sync.meetTranscripts, async ({ user }) => {
  if (!user) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  try {
    const [preference, calendarConnected] = await Promise.all([
      db.userPreference.findUnique({ where: { userId: user.id }, select: { meetTranscripts: true } }),
      hasGoogleCalendarConnection(user.id),
    ]);
    return {
      success: true as const,
      available: config.meetBot.enabled || config.meetTranscripts.enabled,
      enabled: preference?.meetTranscripts === true,
      calendarConnected,
      // With the Meet bot on, it is the source: the Meet REST API flow doesn't run.
      source: config.meetBot.enabled ? ('bot' as const) : ('meet_api' as const),
    };
  } catch (err) {
    logger.error('[CALENDAR_SYNC][ROUTE] Failed to read Meet transcripts setting:', err);
    throw new ContractError(500, { success: false, error: 'Failed to read the setting' });
  }
});

/** PUT /calendar/sync/meet-transcripts { enabled }: turns the setting on or off for the caller. */
export const setMeetTranscripts = controller(api.calendar.sync.setMeetTranscripts, async ({ body, user }) => {
  if (!user) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  const { enabled } = body;
  const workspaceId = user.workspaceId;
  if (!workspaceId) {
    throw new ContractError(400, { success: false, error: 'No workspace selected' });
  }
  // Turning it off is always allowed; turning it on needs a calendar to work with.
  if (enabled && !(await hasGoogleCalendarConnection(user.id))) {
    throw new ContractError(400, { success: false, error: 'calendar_not_connected', message: CALENDAR_NOT_CONNECTED_MESSAGE });
  }
  try {
    await db.userPreference.upsert({
      where: { userId: user.id },
      update: { meetTranscripts: enabled },
      create: { ...USER_PREFERENCE_NOTIFICATION_DEFAULTS, userId: user.id, workspaceId, meetTranscripts: enabled },
    });
    return { success: true as const, enabled };
  } catch (err) {
    logger.error('[CALENDAR_SYNC][ROUTE] Failed to save Meet transcripts setting:', err);
    throw new ContractError(500, { success: false, error: 'Failed to save the setting' });
  }
});

// ─── Xyne Automatic, the Meet bot, in one of the caller's meetings (services/meetBotService.ts) ───

/**
 * The caller's own synced Google Calendar copy of a meeting, or their own Call for a Meet
 * they sent the bot to by link. Only someone with the event on their calendar (organizer
 * or attendee), or who sent the bot there, may see, send or stop it.
 */
async function ownCalendarMeeting(
  user: AuthenticatedUser | undefined,
  callId: string,
  // Sending again is from the calendar only: a link Call ends with its session, and a new
  // paste makes a new one.
  origins: CallOrigin[] = [CallOrigin.GOOGLE_CALENDAR, CallOrigin.MEET_LINK],
) {
  if (!user?.workspaceId) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  const call = await db.call.findFirst({
    where: { id: callId, createdByUserId: user.id, workspaceId: user.workspaceId, callOrigin: { in: origins } },
    select: {
      id: true,
      externalId: true,
      workspaceId: true,
      createdByUserId: true,
      title: true,
      roomLink: true,
      startsAt: true,
      endsAt: true,
      status: true,
      metadata: true,
    },
  });
  if (!call) throw new ContractError(404, { success: false, error: 'not_found', message: 'Meeting not found' });
  return { user, call };
}

/** MeetBotError as the API's answer; anything else is a 500. */
async function meetBotAnswer<T>(action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MeetBotError) {
      throw new ContractError(error.status, { success: false, error: error.code, message: error.message });
    }
    logger.error(`[CALENDAR_SYNC][ROUTE] meet_bot_${action}_failed`, { error });
    throw new ContractError(500, { success: false, error: 'Something went wrong with Xyne Automatic' });
  }
}

/** GET /calendar/sync/calls/:callId/meet-bot: the bot in that meeting, if it was sent. */
export const meetBot = controller(api.calendar.sync.meetBot, async ({ params, user }) => {
  const { call } = await ownCalendarMeeting(user, params.callId);
  return meetBotAnswer('state', async () => ({
    success: true as const,
    available: meetBotService.enabled,
    bot: meetBotService.enabled ? await meetBotService.stateFor(call) : null,
  }));
});

/** POST /calendar/sync/calls/:callId/meet-bot: sends the bot into that meeting now. */
export const sendMeetBot = controller(api.calendar.sync.sendMeetBot, async ({ params, user }) => {
  const { user: caller, call } = await ownCalendarMeeting(user, params.callId, [CallOrigin.GOOGLE_CALENDAR]);
  return meetBotAnswer('send', async () => ({ success: true as const, bot: await meetBotService.sendFor(caller.id, call) }));
});

/** DELETE /calendar/sync/calls/:callId/meet-bot: asks the bot to leave that meeting. */
export const stopMeetBot = controller(api.calendar.sync.stopMeetBot, async ({ params, user }) => {
  const { user: caller, call } = await ownCalendarMeeting(user, params.callId);
  return meetBotAnswer('stop', async () => ({ success: true as const, bot: await meetBotService.stopFor(caller.id, call) }));
});

/** POST /calendar/sync/meet-bot/link: sends the bot into a Google Meet by its link. */
export const sendMeetBotToLink = controller(api.calendar.sync.sendMeetBotToLink, async ({ body, user }) => {
  if (!user?.workspaceId) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  const caller = { id: user.id, workspaceId: user.workspaceId };
  return meetBotAnswer('send_link', async () => ({
    success: true as const,
    ...(await meetBotService.sendToLink(caller, body.meetingUrl)),
  }));
});
