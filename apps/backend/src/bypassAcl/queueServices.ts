import { AuthProvider, EmailType, RotationInterval, TicketStatusV2, UserStatus, UserType } from '@xyne/shared';
import { asService, inWorkspace } from '@/bypassAcl/base';
import { forEachWorkspace, resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import {
  reconcileAndStoreGoogleCalendarChanges,
  reconcileGoogleCalendarCallLinks,
  storeGoogleCalendarEventsAsCalls,
  storeMicrosoftCalendarEventsAsCalls,
} from '@/bypassAcl/workspace/calendarSync';
import { config } from '@/config/env';
import { DatabaseClient, db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { calendarSyncErrorMessage, isPermanentCalendarAuthError } from '@/queues/calendarSyncErrorUtils';
import type { AutoAssignSweepJobData } from '@/queues/autoAssignSweepQueue';
import { emailClassificationQueue, type EmailClassificationJobData } from '@/queues/emailClassificationQueue';
import { callRecordingService } from '@/services/callRecordingService';
import { getCalendarCredentialsBySourceId } from '@/services/calendarTokenRefresh';
import {
  CALENDAR_SYNC_LOOKAHEAD_DAYS,
  MAX_CALENDAR_EVENTS_PER_SYNC,
} from '@/services/calendarSyncConfig';
import {
  fetchAllGoogleEventsForBaseline,
  fetchGoogleEventsInRange,
  fetchGoogleIncrementalChanges,
} from '@/services/googleCalendarApi';
import { GoogleCalendarWatchService } from '@/services/googleCalendarWatchService';
import { GoogleService } from '@/services/googleService';
import { classifyAndTagThread } from '@/services/messageClassification';
import { meetBotService } from '@/services/meetBotService';
import {
  fetchAllMicrosoftEventsForBaseline,
  fetchMicrosoftDeltaChanges,
  fetchMicrosoftEventsInRange,
  isMicrosoftCalendarDeltaLink,
} from '@/services/microsoftCalendarApi';
import { MicrosoftCalendarSubscriptionService } from '@/services/microsoftCalendarSubscriptionService';
import { userAssignmentStateService } from '@/services/userAssignmentStateService';
import { userStatusService } from '@/services/userStatusService';
import { applyRotationForSet, calculateActiveSet, getIntervalDays, getTotalSets } from '@/utils/rotationEngine';
import { requestGroupDrain } from '@/queues/assignmentDrainQueue';
import { logger } from '@/utils/logger';
import { reassignTicketAwayFrom } from '@/utils/ticketReassignment';

/**
 * Queue/worker jobs that run under an ACL scope helper. Each function owns the logic that used to
 * live in a closure inside the queue file named in its JSDoc.
 */

/** How far ahead of the worker's clock a pause's end may be and still be acted on: timer and clock drift. */
const REACTIVATION_EARLY_TOLERANCE_MS = 60_000;

/**
 * Moved from queues/assignmentReactivationQueue.ts. Assignment reactivation: make one user
 * available for assignment again, in their workspace (the job has no ambient tenant context).
 * Resolves false when the user's pause has not ended and nothing was changed.
 */
export function setUserAvailableForAssignmentInWorkspace(userId: string, workspaceId: string): Promise<boolean> {
  return asService(
    ['UserAssignmentState', 'User'],
    'assignment reactivation: make one user available for assignment again, in their workspace',
    'assignment-reactivation-queue',
    workspaceId,
    async () => {
      // The pause ends at the time on the user's presence row. No time there, or one that has not come
      // (the pause was ended or extended since this job was scheduled), leaves the user as they are.
      const presence = await db.userPresence.findUnique({
        where: { userId },
        select: { assignmentUnavailableUntil: true },
      });
      const unavailableUntil = presence?.assignmentUnavailableUntil ?? null;
      if (!unavailableUntil || unavailableUntil.getTime() > Date.now() + REACTIVATION_EARLY_TOLERANCE_MS) {
        logger.warn(
          `[ASSIGNMENT-REACTIVATION] User ${userId} is not due to become available (unavailable until ${unavailableUntil?.toISOString() ?? 'not set'}); skipping`,
        );
        return false;
      }
      await userAssignmentStateService.setAvailableForAssignment(userId);
      return true;
    },
  );
}

export type AutoAssignSweepResult = {
  enqueued: number;
  skippedNoEmail: number;
  skippedNoGroup: number;
  lastJobId: string | null;
};

// How many tickets one sweep will enqueue.
const MAX_JOBS_PER_SWEEP = 1000;
const SCAN_PAGE_SIZE = 500;

// The stagger is what paces the classification worker, which also serves live ticket
// creation.
const STAGGER_MS = 250;

/**
 * Enqueue assignment for every unassigned ticket on the desk created inside the
 * requested window.
 *
 * Only tickets that came in through a desk conversation are eligible: the classification
 * worker needs the conversation's first email, the same one ticket creation passes it.
 * A ticket created by hand on a desk board has no email and is skipped.
 *
 * `runClassification`/`runPriority` are false — the AI outputs are not what is missing,
 * and skipping them avoids spending LLM quota that live traffic needs.
 */
async function sweepAutoAssign(data: AutoAssignSweepJobData): Promise<AutoAssignSweepResult> {
  const prisma = DatabaseClient.getInstance();
  const { channelId, workspaceId } = data;

  // A ticket with no group of its own inherits the desk's default assignee group, which
  // is what ticket creation does too.
  const preference = await prisma.emailChannelPreference.findUnique({
    where: { channelId },
    select: { assigneeUserGroupId: true },
  });
  const defaultGroupId = preference?.assigneeUserGroupId ?? null;

  const where = {
    channelId,
    workspaceId,
    assignedTo: null,
    isArchived: false,
    // COMPLETED/CANCELLED are the only statuses worth excluding — a paused ticket with
    // nobody on it is still a ticket nobody owns.
    statusV2: { notIn: [TicketStatusV2.COMPLETED, TicketStatusV2.CANCELLED] },
    createdAt: { gte: new Date(data.createdFrom), lte: new Date(data.createdTo) },
  };

  let totalJobs = 0;
  let skippedNoEmail = 0;
  let skippedNoGroup = 0;
  let cursorId: string | undefined;
  // The highest-delay job queued, i.e. the last one to run — see `enqueue`.
  let lastJobId: string | null = null;
  
  // Paged rather than one capped read: eligibility (has an email, has a group) cannot be
  // expressed in the query — Email has no relation to Conversation — so a single `take`
  // would hand back a page of ineligible tickets and stop there. A desk carrying a large
  // bulk-import backlog would never reach the tickets that can actually be assigned.
  while (totalJobs < MAX_JOBS_PER_SWEEP) {
    const page = await prisma.ticket.findMany({
      where,
      select: { id: true, channelId: true, conversationId: true, userGroupId: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: SCAN_PAGE_SIZE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    
    cursorId = page[page.length - 1].id;
    
    // One email per conversation, the same one ticket creation passes. Prisma applies
    // `distinct` in memory, so this reads every matching email row for the page and
    // narrows afterwards — fine for the two selected columns, worth knowing before
    // widening them.
    const emails = await prisma.email.findMany({
      where: {
        conversationId: { in: page.map(t => t.conversationId) },
        type: { not: EmailType.COMPOSE },
      },
      select: { id: true, conversationId: true },
      orderBy: [{ conversationId: 'asc' }, { createdAt: 'asc' }],
      distinct: ['conversationId'],
    });
    const firstEmailByConversation = new Map(emails.map(e => [e.conversationId, e.id] as const));
    const jobs: Array<{
      name: string;
      data: EmailClassificationJobData;
      opts: { delay: number; jobId: string; removeOnFail: boolean };
    }> = [];

    for (const ticket of page) {
      if (totalJobs >= MAX_JOBS_PER_SWEEP) break;

      const emailId = firstEmailByConversation.get(ticket.conversationId);
      if (!emailId) {
        // Not a desk-ingested ticket (hand-created, bulk import), or an outbound-only
        // thread the worker could not assign anyway.
        skippedNoEmail++;
        continue;
      }

      // With no group there is nothing to pick an assignee from, so enqueuing would burn
      // a job to do nothing.
      const groupId = ticket.userGroupId ?? defaultGroupId;
      if (!groupId) {
        skippedNoGroup++;
        continue;
      }

      const jobId = `sweep-assign:${ticket.id}`;
      jobs.push({
        name: 'classify',
        data: {
          ticketId: ticket.id,
          channelId: ticket.channelId,
          emailId,
          groupId,
          runClassification: false,
          runPriority: false,
          runAssignment: true,
        },
        opts: {
          delay: totalJobs * STAGGER_MS,
          jobId,
          removeOnFail: true,
        },
      });
      lastJobId = jobId;
      totalJobs++;
    }

    if (jobs.length > 0) {
      await emailClassificationQueue.getQueue().addBulk(jobs);
    }

    if (page.length < SCAN_PAGE_SIZE) break;
  }

  if (totalJobs === MAX_JOBS_PER_SWEEP) {
    logger.warn(
      `[AUTO-ASSIGN-SWEEP] Channel ${channelId} stopped at its budget ` +
      `(enqueued=${totalJobs}); press Auto-assign now again to continue.`,
    );
  }

  return { enqueued: totalJobs, skippedNoEmail, skippedNoGroup, lastJobId };
}

/**
 * Moved from queues/autoAssignSweepQueue.ts. Auto-assign sweep: enqueue assignment for one desk's
 * unassigned tickets, in the desk's own workspace as the user who asked for the sweep.
 */
export async function sweepUnassignedTicketsInDeskWorkspace(data: AutoAssignSweepJobData): Promise<AutoAssignSweepResult> {
  // The desk's workspace is the channel row's; the one the job carries is only logged.
  const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'channel', { id: data.channelId });
  if (workspaceId !== data.workspaceId) {
    logger.warn(
      `[AUTO-ASSIGN-SWEEP] Channel ${data.channelId} is in workspace ${workspaceId}; the job carried ${data.workspaceId}`,
    );
  }
  return inWorkspace(
    ['Ticket', 'EmailChannelPreference', 'Conversation', 'Message'],
    'auto-assign sweep: enqueue assignment for one desk\'s unassigned tickets',
    { userId: data.requestedBy, workspaceId },
    async () => await sweepAutoAssign({ ...data, workspaceId }),
  );
}

const GMAIL_RENEWAL_TAG = '[GmailWatchRenewal]';

// Process N sources concurrently per batch. Gmail's per-user quota is
// generous; keep this modest so one slow source doesn't stall the cycle.
const GMAIL_RENEWAL_BATCH_SIZE = 10;

// Same "permanent auth failure" detection used by the manual refetch flow
// (external-source-sync.ts:174). Seeing one of these means the refresh token
// has been revoked and there's no way to recover from a background job —
// deactivate so we stop pounding a dead credential.
const GMAIL_PERMANENT_AUTH_ERROR = /invalid_grant|unauthorized_client|invalid_token/i;

const gmailRenewalSourceRepo = new ExternalSourceRepository();

type GmailRenewResult =
  | { status: 'renewed'; expiration: string; historyId: string }
  | { status: 'deactivated'; reason: string }
  | { status: 'failed'; reason: string };

async function renewGmailWatchForSource(source: {
  id: string;
  name: string;
  credentials: string;
}): Promise<GmailRenewResult> {
  try {
    const svc = GoogleService.fromEncryptedCredentials(source.credentials, source.id);
    const result = await svc.renewGmailWatch();
    logger.info(`${GMAIL_RENEWAL_TAG} renewed`, {
      sourceName: source.name,
      historyId: result.historyId,
      expiration: result.expiration,
    });
    return { status: 'renewed', expiration: result.expiration, historyId: result.historyId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (GMAIL_PERMANENT_AUTH_ERROR.test(message)) {
      try {
        await gmailRenewalSourceRepo.update(source.id, { isActive: false });
        logger.error(`${GMAIL_RENEWAL_TAG} deactivated source due to bad credentials`, {
          sourceName: source.name,
          error: message,
        });
      } catch (deactivateErr) {
        logger.error(`${GMAIL_RENEWAL_TAG} failed to deactivate source`, {
          sourceName: source.name,
          error: deactivateErr,
        });
      }
      return { status: 'deactivated', reason: message };
    }
    logger.warn(`${GMAIL_RENEWAL_TAG} renewal failed (transient)`, {
      sourceName: source.name,
      error: message,
    });
    return { status: 'failed', reason: message };
  }
}

async function renewAllGmailWatches(): Promise<void> {
  const startedAt = Date.now();
  const sources = await gmailRenewalSourceRepo.findAll({
    sourceType: { in: [ExternalSourcePlatform.GOOGLE, 'google-channel-email'] },
    isActive: true,
  });

  logger.info(`${GMAIL_RENEWAL_TAG} cycle started`, { total: sources.length });

  let renewed = 0;
  let failed = 0;
  let deactivated = 0;

  for (let i = 0; i < sources.length; i += GMAIL_RENEWAL_BATCH_SIZE) {
    const batch = sources.slice(i, i + GMAIL_RENEWAL_BATCH_SIZE);
    const results = await Promise.all(batch.map(renewGmailWatchForSource));
    for (const r of results) {
      if (r.status === 'renewed') renewed++;
      else if (r.status === 'deactivated') deactivated++;
      else failed++;
    }
  }

  logger.info(`${GMAIL_RENEWAL_TAG} cycle complete`, {
    total: sources.length,
    renewed,
    failed,
    deactivated,
    durationMs: Date.now() - startedAt,
  });
}

/**
 * Moved from queues/gmailWatchRenewalQueue.ts. Gmail watch renewal: renew expiring Gmail watches,
 * one workspace at a time.
 */
export function renewAllGmailWatchesAcrossWorkspaces(): Promise<void> {
  return forEachWorkspace(
    ['ExternalSource'],
    'gmail watch renewal: renew expiring Gmail watches, one workspace at a time',
    'gmail-watch-renewal-queue',
    async () => await renewAllGmailWatches(),
  ).then(() => undefined);
}

const GOOGLE_CALENDAR_TAG = '[CALENDAR_SYNC][GOOGLE][QUEUE]';

export type GoogleCalendarSyncJobData = {
  sourceId?: string;
  syncToken?: string;
  pageToken?: string;
};

export type GoogleIncrementalContinuation = {
  sourceId: string;
  syncToken: string;
  pageToken: string;
};

/** Runs a sync job in its source's own workspace; a source that is gone runs unscoped and fails as before. */
async function googleInSourceWorkspace<T>(jobData: GoogleCalendarSyncJobData, fn: () => Promise<T>): Promise<T> {
  const workspaceId = jobData.sourceId
    ? await resolveWorkspaceIdFromModel(db, 'externalSource', { id: jobData.sourceId }).catch(() => null)
    : null;
  if (!workspaceId) return fn();
  return asService(
    ['ExternalSource', 'Call', 'CallParticipant', 'User'],
    'google calendar sync: sync one calendar source, in its workspace',
    'google-calendar-sync-queue',
    workspaceId,
    fn,
  );
}

async function googleResolveSourceId(jobData: GoogleCalendarSyncJobData): Promise<string> {
  if (jobData.sourceId) return jobData.sourceId;
  throw new Error(
    'Google calendar sync job missing sourceId; email-based calendar jobs are not supported'
  );
}

async function googlePerformManualSync(sourceId: string): Promise<void> {
  const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);
  if (!credentials) {
    throw new Error(`No active Google calendar credentials found for source ${sourceId}`);
  }

  const userId = credentials.userId;
  const user = await repositories.users.findById(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  logger.info(`${GOOGLE_CALENDAR_TAG} Manual sync for user ${user.email}`, { sourceId, userId });

  const now = new Date();
  const future = new Date(now);
  future.setDate(future.getDate() + CALENDAR_SYNC_LOOKAHEAD_DAYS);

  try {
    const { events, truncated } = await fetchGoogleEventsInRange(
      credentials.accessToken,
      user.workspaceId,
      now,
      future,
      MAX_CALENDAR_EVENTS_PER_SYNC
    );

    const reconciledEvents = await reconcileGoogleCalendarCallLinks(
      userId,
      user.workspaceId,
      events,
      credentials,
      user.email,
    );

    await storeGoogleCalendarEventsAsCalls(userId, user.workspaceId, reconciledEvents, user.email, {
      isFullSync: true,
      timeRange: { startsAfter: now, startsBefore: future },
      skipCancelRemoved: truncated,
    });

    await GoogleCalendarWatchService.updateSyncStateBySourceId(sourceId, undefined, true);

    logger.info(`${GOOGLE_CALENDAR_TAG} Manual sync complete for user ${user.email}: ${events.length} event(s)`, {
      sourceId,
      userId,
    });
    if (truncated) {
      logger.warn(`${GOOGLE_CALENDAR_TAG} Manual sync hit event cap for user ${user.email}`, { sourceId, userId });
    }
  } catch (err) {
    const errorMessage = calendarSyncErrorMessage(err);
    logger.error(`${GOOGLE_CALENDAR_TAG} Sync failed for source ${sourceId}: ${errorMessage}`);
    if (isPermanentCalendarAuthError(err)) {
      logger.error(`${GOOGLE_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`);
      await GoogleCalendarWatchService.updateSyncStateBySourceId(sourceId, undefined, false);
    } else {
      logger.warn(`${GOOGLE_CALENDAR_TAG} Transient sync failure, keeping source active ${sourceId}`);
    }
    throw err;
  }
}

async function googlePerformIncrementalSync(
  sourceId: string,
  jobData: GoogleCalendarSyncJobData
): Promise<GoogleIncrementalContinuation | null> {
  const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.GOOGLE);
  if (!credentials) {
    throw new Error(`No active Google calendar credentials found for source ${sourceId}`);
  }

  const userId = credentials.userId;
  const user = await repositories.users.findById(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  const subscription = await repositories.externalSources.findById(sourceId);

  if (!subscription?.lastSyncCursor) {
    logger.info(`${GOOGLE_CALENDAR_TAG} No syncToken, establishing baseline for user ${user.email}`, {
      sourceId,
      userId,
    });

    const { events, nextSyncToken, truncated } = await fetchAllGoogleEventsForBaseline(
      credentials.accessToken,
      user.workspaceId,
      MAX_CALENDAR_EVENTS_PER_SYNC
    );

    const reconciledEvents = await reconcileGoogleCalendarCallLinks(
      userId,
      user.workspaceId,
      events,
      credentials,
      user.email,
    );

    await storeGoogleCalendarEventsAsCalls(userId, user.workspaceId, reconciledEvents, user.email, {
      isFullSync: true,
      skipCancelRemoved: truncated,
    });
    await GoogleCalendarWatchService.updateSyncStateBySourceId(sourceId, nextSyncToken, true);

    logger.info(`${GOOGLE_CALENDAR_TAG} Baseline established for user ${user.email}: ${events.length} event(s)`, {
      sourceId,
      userId,
    });
    if (truncated) {
      logger.warn(`${GOOGLE_CALENDAR_TAG} Baseline sync hit event cap for user ${user.email}`, {
        sourceId,
        userId,
      });
    }
    return null;
  }

  logger.info(`${GOOGLE_CALENDAR_TAG} Incremental sync for user ${user.email}`, { sourceId, userId });

  try {
    const syncToken = jobData.syncToken ?? subscription.lastSyncCursor;
    const result = await fetchGoogleIncrementalChanges(credentials.accessToken, user.workspaceId, syncToken, {
      maxEvents: MAX_CALENDAR_EVENTS_PER_SYNC,
      pageToken: jobData.pageToken,
    });

    if (result.needsFullSync) {
      logger.warn(`${GOOGLE_CALENDAR_TAG} syncToken expired, re-establishing baseline for user ${user.email}`, {
        sourceId,
        userId,
      });

      const { events, nextSyncToken, truncated } = await fetchAllGoogleEventsForBaseline(
        credentials.accessToken,
        user.workspaceId,
        MAX_CALENDAR_EVENTS_PER_SYNC
      );

      const reconciledEvents = await reconcileGoogleCalendarCallLinks(
        userId,
        user.workspaceId,
        events,
        credentials,
        user.email,
      );

      await storeGoogleCalendarEventsAsCalls(userId, user.workspaceId, reconciledEvents, user.email, {
        isFullSync: true,
        skipCancelRemoved: truncated,
      });
      await GoogleCalendarWatchService.updateSyncStateBySourceId(sourceId, nextSyncToken, true);

      logger.info(
        `${GOOGLE_CALENDAR_TAG} Baseline re-established for user ${user.email}: ${events.length} event(s)`,
        { sourceId, userId }
      );
      if (truncated) {
        logger.warn(`${GOOGLE_CALENDAR_TAG} Baseline re-sync hit event cap for user ${user.email}`, {
          sourceId,
          userId,
        });
      }
      return null;
    }

    await reconcileAndStoreGoogleCalendarChanges(userId, user.workspaceId, result.events, credentials, user.email);

    if (result.nextPageToken) {
      logger.warn(`${GOOGLE_CALENDAR_TAG} Incremental sync hit event cap, scheduling continuation`, {
        sourceId,
      });
      return { sourceId, syncToken, pageToken: result.nextPageToken };
    }

    if (result.nextSyncToken) {
      await GoogleCalendarWatchService.updateSyncStateBySourceId(
        sourceId,
        result.nextSyncToken,
        true
      );
    }

    logger.info(
      `${GOOGLE_CALENDAR_TAG} Incremental sync complete for user ${user.email}: ${result.events.length} changed event(s)`,
      { sourceId, userId }
    );
    return null;
  } catch (err) {
    if (isPermanentCalendarAuthError(err)) {
      logger.error(`${GOOGLE_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`, {
        error: calendarSyncErrorMessage(err),
      });
      await GoogleCalendarWatchService.updateSyncStateBySourceId(
        sourceId,
        subscription?.lastSyncCursor,
        false
      );
    } else {
      logger.warn(`${GOOGLE_CALENDAR_TAG} Transient sync failure, keeping source active ${sourceId}`, {
        error: calendarSyncErrorMessage(err),
      });
    }
    throw err;
  }
}

async function googleDeactivateSourceOnPermanentAuthError(sourceId: string, err: unknown): Promise<void> {
  if (!isPermanentCalendarAuthError(err)) return;

  logger.error(`${GOOGLE_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`, {
    error: calendarSyncErrorMessage(err),
  });
  await GoogleCalendarWatchService.updateSyncStateBySourceId(sourceId, undefined, false);
}

/**
 * Moved from queues/googleCalendarSyncQueue.ts. Runs one manual google calendar sync job in its source's own workspace
 * (a source that is gone runs unscoped and fails as before).
 */
export function runGoogleCalendarManualSyncJob(jobData: GoogleCalendarSyncJobData): Promise<void> {
  return googleInSourceWorkspace(jobData, async () => {
    const sourceId = await googleResolveSourceId(jobData);
    try {
      await googlePerformManualSync(sourceId);
    } catch (err) {
      await googleDeactivateSourceOnPermanentAuthError(sourceId, err);
      throw err;
    }
  });
}

/**
 * Moved from queues/googleCalendarSyncQueue.ts. Runs one incremental google calendar sync job in its source's own
 * workspace and returns the continuation (if any) for the caller to schedule.
 */
export function runGoogleCalendarIncrementalSyncJob(
  jobData: GoogleCalendarSyncJobData,
): Promise<GoogleIncrementalContinuation | null> {
  return googleInSourceWorkspace(jobData, async () => {
    const sourceId = await googleResolveSourceId(jobData);
    let continuation: GoogleIncrementalContinuation | null;
    try {
      continuation = await googlePerformIncrementalSync(sourceId, jobData);
    } catch (err) {
      await googleDeactivateSourceOnPermanentAuthError(sourceId, err);
      throw err;
    }
    return continuation;
  });
}

const MICROSOFT_CALENDAR_TAG = '[CALENDAR_SYNC][MICROSOFT][QUEUE]';

export type MicrosoftCalendarSyncJobData = {
  sourceId?: string;
  deltaLink?: string;
};

export type MicrosoftIncrementalContinuation = {
  sourceId: string;
  deltaLink: string;
};

/** Runs a sync job in its source's own workspace; a source that is gone runs unscoped and fails as before. */
async function microsoftInSourceWorkspace<T>(jobData: MicrosoftCalendarSyncJobData, fn: () => Promise<T>): Promise<T> {
  const workspaceId = jobData.sourceId
    ? await resolveWorkspaceIdFromModel(db, 'externalSource', { id: jobData.sourceId }).catch(() => null)
    : null;
  if (!workspaceId) return fn();
  return asService(
    ['ExternalSource', 'Call', 'CallParticipant', 'User'],
    'microsoft calendar sync: sync one calendar source, in its workspace',
    'microsoft-calendar-sync-queue',
    workspaceId,
    fn,
  );
}

async function microsoftResolveSourceId(jobData: MicrosoftCalendarSyncJobData): Promise<string> {
  if (jobData.sourceId) return jobData.sourceId;
  throw new Error(
    'Microsoft calendar sync job missing sourceId; email-based calendar jobs are not supported'
  );
}

async function microsoftPerformManualSync(sourceId: string): Promise<void> {
  const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.MICROSOFT);
  if (!credentials) {
    throw new Error(`No active Microsoft calendar credentials found for source ${sourceId}`);
  }

  const userId = credentials.userId;
  const user = await repositories.users.findById(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  logger.info(`${MICROSOFT_CALENDAR_TAG} Manual sync for user ${user.email}`, { sourceId, userId });

  const now = new Date();
  const future = new Date(now);
  future.setDate(future.getDate() + CALENDAR_SYNC_LOOKAHEAD_DAYS);

  try {
    const { events, truncated } = await fetchMicrosoftEventsInRange(
      credentials.accessToken,
      now,
      future,
      MAX_CALENDAR_EVENTS_PER_SYNC
    );

    await storeMicrosoftCalendarEventsAsCalls(userId, user.workspaceId, events, user.email, {
      isFullSync: true,
      timeRange: { startsAfter: now, startsBefore: future },
      skipCancelRemoved: truncated,
    });

    await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(sourceId, undefined, true);

    logger.info(`${MICROSOFT_CALENDAR_TAG} Manual sync complete for user ${user.email}: ${events.length} event(s)`, {
      sourceId,
      userId,
    });
    if (truncated) {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} Manual sync hit event cap for user ${user.email}`, { sourceId, userId });
    }
  } catch (err) {
    const errorMessage = calendarSyncErrorMessage(err);
    logger.error(`${MICROSOFT_CALENDAR_TAG} Sync failed for source ${sourceId}: ${errorMessage}`);
    if (isPermanentCalendarAuthError(err)) {
      logger.error(`${MICROSOFT_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`);
      await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(
        sourceId,
        undefined,
        false
      );
    } else {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} Transient sync failure, keeping source active ${sourceId}`);
    }
    throw err;
  }
}

/** The job without its deltaLink when that is not a calendar delta link: the sync then resumes from the stored cursor. */
function microsoftJobWithUsableDeltaLink(jobData: MicrosoftCalendarSyncJobData): MicrosoftCalendarSyncJobData {
  if (jobData.deltaLink == null || isMicrosoftCalendarDeltaLink(jobData.deltaLink)) return jobData;
  logger.warn(`${MICROSOFT_CALENDAR_TAG} Job deltaLink is not a calendar delta link, using the stored cursor`, {
    sourceId: jobData.sourceId,
  });
  const { deltaLink: _ignored, ...rest } = jobData;
  return rest;
}

async function microsoftPerformIncrementalSync(
  sourceId: string,
  jobData: MicrosoftCalendarSyncJobData
): Promise<MicrosoftIncrementalContinuation | null> {
  const credentials = await getCalendarCredentialsBySourceId(sourceId, AuthProvider.MICROSOFT);
  if (!credentials) {
    throw new Error(`No active Microsoft calendar credentials found for source ${sourceId}`);
  }

  const userId = credentials.userId;
  const user = await repositories.users.findById(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  const subscription = await repositories.externalSources.findById(sourceId);

  if (!subscription?.lastSyncCursor) {
    logger.info(`${MICROSOFT_CALENDAR_TAG} No deltaLink, establishing baseline for user ${user.email}`, {
      sourceId,
      userId,
    });

    const { events, deltaLink, truncated } = await fetchAllMicrosoftEventsForBaseline(
      credentials.accessToken,
      CALENDAR_SYNC_LOOKAHEAD_DAYS,
      MAX_CALENDAR_EVENTS_PER_SYNC
    );

    await storeMicrosoftCalendarEventsAsCalls(userId, user.workspaceId, events, user.email, {
      isFullSync: true,
      skipCancelRemoved: truncated,
    });
    await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(sourceId, deltaLink, true);

    logger.info(`${MICROSOFT_CALENDAR_TAG} Baseline established for user ${user.email}: ${events.length} event(s)`, {
      sourceId,
      userId,
    });
    if (truncated) {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} Baseline sync hit event cap for user ${user.email}`, {
        sourceId,
        userId,
      });
    }
    return null;
  }

  logger.info(`${MICROSOFT_CALENDAR_TAG} Incremental sync for user ${user.email}`, { sourceId, userId });

  try {
    const deltaLink = jobData.deltaLink ?? subscription.lastSyncCursor;
    const result = await fetchMicrosoftDeltaChanges(
      credentials.accessToken,
      deltaLink,
      MAX_CALENDAR_EVENTS_PER_SYNC
    );

    if (result.needsFullSync) {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} deltaLink expired, re-establishing baseline for user ${user.email}`, {
        sourceId,
        userId,
      });

      const {
        events,
        deltaLink: newDeltaLink,
        truncated,
      } = await fetchAllMicrosoftEventsForBaseline(
        credentials.accessToken,
        CALENDAR_SYNC_LOOKAHEAD_DAYS,
        MAX_CALENDAR_EVENTS_PER_SYNC
      );

      await storeMicrosoftCalendarEventsAsCalls(userId, user.workspaceId, events, user.email, {
        isFullSync: true,
        skipCancelRemoved: truncated,
      });
      await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(
        sourceId,
        newDeltaLink,
        true
      );

      logger.info(
        `${MICROSOFT_CALENDAR_TAG} Baseline re-established for user ${user.email}: ${events.length} event(s)`,
        { sourceId, userId }
      );
      if (truncated) {
        logger.warn(`${MICROSOFT_CALENDAR_TAG} Baseline re-sync hit event cap for user ${user.email}`, {
          sourceId,
          userId,
        });
      }
      return null;
    }

    await storeMicrosoftCalendarEventsAsCalls(userId, user.workspaceId, result.events, user.email, { isFullSync: false });

    if (result.nextLink) {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} Incremental sync hit event cap, scheduling continuation`, {
        sourceId,
      });
      return { sourceId, deltaLink: result.nextLink };
    }

    if (result.newDeltaLink) {
      await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(
        sourceId,
        result.newDeltaLink,
        true
      );
    }

    logger.info(
      `${MICROSOFT_CALENDAR_TAG} Incremental sync complete for user ${user.email}: ${result.events.length} changed event(s)`,
      { sourceId, userId }
    );
    return null;
  } catch (err) {
    if (isPermanentCalendarAuthError(err)) {
      logger.error(`${MICROSOFT_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`, {
        error: calendarSyncErrorMessage(err),
      });
      await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(
        sourceId,
        subscription?.lastSyncCursor,
        false
      );
    } else {
      logger.warn(`${MICROSOFT_CALENDAR_TAG} Transient sync failure, keeping source active ${sourceId}`, {
        error: calendarSyncErrorMessage(err),
      });
    }
    throw err;
  }
}

async function microsoftDeactivateSourceOnPermanentAuthError(sourceId: string, err: unknown): Promise<void> {
  if (!isPermanentCalendarAuthError(err)) return;

  logger.error(`${MICROSOFT_CALENDAR_TAG} Permanent auth failure, deactivating source ${sourceId}`, {
    error: calendarSyncErrorMessage(err),
  });
  await MicrosoftCalendarSubscriptionService.updateSyncStateBySourceId(sourceId, undefined, false);
}

/**
 * Moved from queues/microsoftCalendarSyncQueue.ts. Runs one manual microsoft calendar sync job in its source's own workspace
 * (a source that is gone runs unscoped and fails as before).
 */
export function runMicrosoftCalendarManualSyncJob(jobData: MicrosoftCalendarSyncJobData): Promise<void> {
  return microsoftInSourceWorkspace(jobData, async () => {
    const sourceId = await microsoftResolveSourceId(jobData);
    try {
      await microsoftPerformManualSync(sourceId);
    } catch (err) {
      await microsoftDeactivateSourceOnPermanentAuthError(sourceId, err);
      throw err;
    }
  });
}

/**
 * Moved from queues/microsoftCalendarSyncQueue.ts. Runs one incremental microsoft calendar sync job in its source's own
 * workspace and returns the continuation (if any) for the caller to schedule.
 */
export function runMicrosoftCalendarIncrementalSyncJob(
  jobData: MicrosoftCalendarSyncJobData,
): Promise<MicrosoftIncrementalContinuation | null> {
  return microsoftInSourceWorkspace(jobData, async () => {
    const sourceId = await microsoftResolveSourceId(jobData);
    let continuation: MicrosoftIncrementalContinuation | null;
    try {
      continuation = await microsoftPerformIncrementalSync(sourceId, microsoftJobWithUsableDeltaLink(jobData));
    } catch (err) {
      await microsoftDeactivateSourceOnPermanentAuthError(sourceId, err);
      throw err;
    }
    return continuation;
  });
}

/**
 * Moved from queues/meetBotQueue.ts. Meet bot sweep: auto-join starting meets and sweep lost bots,
 * one workspace at a time.
 */
export function runMeetBotPassAcrossWorkspaces(): Promise<void> {
  return forEachWorkspace(
    ['Call', 'CallParticipant', 'User', 'UserPreference'],
    'meet bot sweep: auto-join starting meets and sweep lost bots, one workspace at a time',
    'meet-bot-queue',
    async () => await meetBotService.runOnce(),
  ).then(() => undefined);
}

/**
 * Moved from queues/messageClassificationQueue.ts. Message classification: classify and tag one
 * thread, in its workspace (the job has no ambient tenant context).
 */
export function classifyAndTagThreadInWorkspace(conversationId: string, workspaceId: string) {
  return asService(
    ['Conversation', 'Message', 'Tag'],
    'message classification: classify and tag one thread, in its workspace',
    'message-classification-queue',
    workspaceId,
    async () => await classifyAndTagThread(conversationId),
  );
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Check all user groups with auto-rotation enabled and apply rotations
 * where the interval has been reached
 */
async function checkAndApplyRotations(): Promise<void> {
  const prisma = DatabaseClient.getInstance();
  const now = new Date();

  try {
    // Get all user groups with auto-rotation enabled
    const groups = await prisma.userGroup.findMany({
      where: {
        autoRotationEnabled: true,
        rotationStartDate: { not: null },
      },
    });


    for (const group of groups) {
      if (!group.rotationStartDate || !group.rotationInterval) continue;

      const daysElapsed = Math.round((now.getTime() - group.rotationStartDate.getTime()) / MS_PER_DAY);
      if (daysElapsed < 0) continue;

      const intervalDays = getIntervalDays(group.rotationInterval as RotationInterval);

      if (daysElapsed % intervalDays === 0) {
        logger.info(`[ON-CALL-ROTATION] Rotating group ${group.id} (${group.name})`);
        await applyRotationForGroup(group.id, group.workspaceId, group.rotationStartDate, group.rotationInterval as RotationInterval, daysElapsed);
      }
    }
  } catch (error) {
    logger.error('[ON-CALL-ROTATION] Error checking rotations:', error);
    throw error;
  }
}

/**
 * Apply rotation for a specific user group.
 * Only updates onCall field, never mutates isActiveForAssignment.
 */
async function applyRotationForGroup(
  userGroupId: string,
  workspaceId: string,
  rotationStartDate: Date,
  interval: RotationInterval,
  daysElapsed?: number
): Promise<void> {
  try {
    const totalSets = await getTotalSets(userGroupId);
    const activeSet = calculateActiveSet(rotationStartDate, totalSets, interval, daysElapsed);
    const updatedCount = await applyRotationForSet(userGroupId, activeSet);
    requestGroupDrain(userGroupId, workspaceId, 'rotation');

    logger.info(`[ON-CALL-ROTATION] Applied rotation for group ${userGroupId}: ${updatedCount} users updated`);
  } catch (error) {
    logger.error(`[ON-CALL-ROTATION] Error applying rotation for group ${userGroupId}:`, error);
    throw error;
  }
}

/**
 * Moved from queues/onCallRotationQueue.ts. On-call rotation: apply due rotations, one workspace
 * at a time.
 */
export function applyDueOnCallRotationsAcrossWorkspaces(): Promise<void> {
  return forEachWorkspace(
    ['UserGroup', 'UserGroupMapping'],
    'on-call rotation: apply due rotations, one workspace at a time',
    'on-call-rotation-queue',
    async () => await checkAndApplyRotations(),
  ).then(() => undefined);
}

/**
 * Moved from queues/presenceCleanupQueue.ts. Presence cleanup: mark one user offline after the
 * grace period, in their workspace (the job has no ambient tenant context).
 */
export function markUserOfflineInWorkspace(userId: string, workspaceId: string) {
  return asService(
    ['User', 'UserPresence'],
    'presence cleanup: mark one user offline after the grace period, in their workspace',
    'presence-cleanup-queue',
    workspaceId,
    async () => await userStatusService.markUserOffline(userId),
  );
}

/**
 * Moved from queues/recorderSweepQueue.ts. Recorder sweep: settle recordings stuck waiting for a
 * recorder, one workspace at a time.
 */
export function sweepRecorderJobsAcrossWorkspaces(): Promise<void> {
  return forEachWorkspace(
    ['CallRecording', 'Call'],
    'recorder sweep: settle recordings stuck waiting for a recorder, one workspace at a time',
    'recorder-sweep-queue',
    async () => await callRecordingService.sweepRecorderJobs(),
  ).then(() => undefined);
}

/**
 * Moved from queues/recordingCleanupQueue.ts. Recording cleanup: expire old recordings, one
 * workspace at a time.
 */
export function cleanupExpiredRecordingsAcrossWorkspaces(): Promise<void> {
  return forEachWorkspace(
    ['CallRecording', 'MessageAttachment'],
    'recording cleanup: expire old recordings, one workspace at a time',
    'recording-cleanup-queue',
    async () => await callRecordingService.cleanupExpiredRecordings(),
  ).then(() => undefined);
}

/**
 * Moved from queues/recordingStitchQueue.ts. Recording stitch: stitch one recording, in its
 * workspace (the job has no ambient tenant context).
 */
export function stitchRecordingInWorkspace(recordingId: string, workspaceId: string) {
  return asService(
    ['CallRecording', 'Call', 'Message', 'MessageAttachment'],
    'recording stitch: stitch one recording, in its workspace',
    'recording-stitch-queue',
    workspaceId,
    async () => await callRecordingService.stitchRecording(recordingId),
  );
}

const TICKET_REASSIGN_OPEN_STATUSES: string[] = [TicketStatusV2.TODO, TicketStatusV2.STARTED];
const TICKET_REASSIGN_BATCH_SIZE = 50;

/**
 * Moved from queues/ticketReassignmentQueue.ts. Ticket reassignment: move a now-unavailable
 * member's open tickets within their group's workspace.
 */
export function reassignOpenTicketsAwayFromUserInWorkspace(
  userId: string,
  userGroupId: string,
  workspaceId: string,
  options: { onlyIfGroupAllows?: boolean } = {},
): Promise<void> {
  const prisma = DatabaseClient.getInstance();
  return asService(
    ['Ticket', 'UserGroup', 'UserGroupMapping', 'User'],
    'ticket reassignment: move a now-unavailable member\'s open tickets within their group\'s workspace',
    'ticket-reassignment-queue',
    workspaceId,
    async () => {
      if (options.onlyIfGroupAllows) {
        const group = await prisma.userGroup.findUnique({
          where: { id: userGroupId },
          select: { reassignOnUnavailable: true },
        });
        if (group?.reassignOnUnavailable !== true) {
          logger.info(`⏭️ [TICKET-REASSIGNMENT] Group ${userGroupId} does not reassign on unavailable; skipping user ${userId}`);
          return;
        }
      }

      // Tickets move only away from a member who has stopped taking work in the group, as every caller that
      // schedules this has just made true: removed from the group, deactivated, or not active for assignment
      // (no state row counts as not active). A member who is still taking work keeps their tickets.
      const [membership, assignmentState, member] = await Promise.all([
        prisma.userGroupMapping.findFirst({ where: { userId, userGroupId }, select: { id: true } }),
        prisma.userAssignmentState.findFirst({ where: { userId, userGroupId }, select: { isActiveForAssignment: true } }),
        prisma.user.findUnique({ where: { id: userId }, select: { status: true } }),
      ]);
      const stillTakingWork =
        membership !== null &&
        assignmentState?.isActiveForAssignment === true &&
        member !== null &&
        member.status !== UserStatus.INACTIVE;
      if (stillTakingWork) {
        logger.warn(
          `⏭️ [TICKET-REASSIGNMENT] User ${userId} is an active member of group ${userGroupId} and available for assignment; skipping`,
        );
        return;
      }

      logger.info(`🔄 [TICKET-REASSIGNMENT] Processing open tickets for user ${userId} in group ${userGroupId}`);

      // Walk the ticket table forward by id in small pages so a user with a large
      // backlog never loads their full open-ticket set into memory at once, and
      // ticket reassignments run one at a time (not Promise.all) to keep DB load low.
      let lastProcessedId: string | undefined;
      let hasMoreTickets = true;
      let scanned = 0;
      let reassigned = 0;
      let requeued = 0;

      while (hasMoreTickets) {
        const tickets = await prisma.ticket.findMany({
          where: {
            assignedTo: userId,
            userGroupId,
            isArchived: false,
            statusV2: { in: TICKET_REASSIGN_OPEN_STATUSES },
            ...(lastProcessedId ? { id: { gt: lastProcessedId } } : {}),
          },
          select: { id: true, boardId: true, projectId: true, channelId: true, workspaceId: true },
          orderBy: { id: 'asc' },
          take: TICKET_REASSIGN_BATCH_SIZE,
        });

        if (tickets.length === 0) {
          break;
        }

        for (const ticket of tickets) {
          scanned++;
          try {
            // Boards without role slots unassign the ticket and queue it for auto-assign.
            // On role-slot boards, no eligible replacement (e.g. no other on-call/active
            // member) leaves the ticket assigned to the now-unavailable user.
            const newAssigneeId = await reassignTicketAwayFrom(
              { ...ticket, userGroupId },
              userId,
            );
            if (newAssigneeId) {
              reassigned++;
            } else {
              const current = await prisma.ticket.findUnique({ where: { id: ticket.id }, select: { assignedTo: true } });
              if (current && current.assignedTo === null) {
                requeued++;
              }
            }
          } catch (error) {
            logger.error(`❌ [TICKET-REASSIGNMENT] Failed to reassign ticket ${ticket.id}:`, error);
          }
        }

        lastProcessedId = tickets[tickets.length - 1].id;
        hasMoreTickets = tickets.length === TICKET_REASSIGN_BATCH_SIZE;
      }

      logger.info(
        `✅ [TICKET-REASSIGNMENT] Completed for user ${userId} in group ${userGroupId}: reassigned ${reassigned}, requeued ${requeued} of ${scanned} open ticket(s)`
      );
    },
  );
}

/**
 * Moved from queues/transcriptReadyQueue.ts. Transcript ready: read the call by its room name,
 * in its workspace (the job has no ambient tenant context).
 */
export function findCallByExternalIdInWorkspace(callId: string, workspaceId: string) {
  return asService(
    ['Call'],
    'transcript ready: read the call, in its workspace',
    'transcript-ready-queue',
    workspaceId,
    async () => await repositories.calls.findByExternalId(callId),
  );
}

export type HintNameRows = [Array<{ name: string | null }>, Array<{ name: string | null }>];

/** Bot users, then active human users on our own domain, within whatever scope the caller has open. */
export async function queryHintNameRows(): Promise<HintNameRows> {
  const db = DatabaseClient.getInstance();
  return await Promise.all([
    db.user.findMany({
      where: { userType: UserType.BOT },
      select: { name: true },
      orderBy: { name: 'asc' },
    }),
    db.user.findMany({
      where: {
        status: UserStatus.ACTIVE,
        userType: { not: UserType.BOT },
        ...(config.orgEmailDomain
          ? { email: { endsWith: `@${config.orgEmailDomain}`, mode: 'insensitive' as const } }
          : {}),
      },
      select: { name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
}

/**
 * Moved from queues/warmUserRegistryQueue.ts. Warm user registry: STT hint names (bots, active
 * org-domain users), read one workspace at a time.
 */
export function queryHintNameRowsAcrossWorkspaces(): Promise<HintNameRows[]> {
  return forEachWorkspace(
    ['User'],
    'warm user registry: STT hint names (bots, active org-domain users), one workspace at a time',
    'warm-user-registry',
    queryHintNameRows,
  );
}
