import Bull from 'bull';
import { ActivityClassification, NotificationType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { adapterRegistry } from '@/integrations/core/adapterRegistry';
import '@/integrations';
import { notificationService } from '@/notification-service';
import { activityService } from '@/services/activity/activityService';
import {
  emailFetchQueue,
  type EmailFetchJobData,
  type SocialMediaFetchJobData,
  type EmailFetchQueueJobData,
  type CursorCatchupJobData,
} from '@/queues/emailFetchQueue';
import { catchUpEmailSource, refetchEmailSource, syncSocialMediaSources } from '@/bypassAcl/emailFetchServices';
import { getHttpStatus } from '@/services/googleService';
import { seedSyncCursor } from '@/services/syncCursorRecovery';
import { runExclusiveMailboxSync } from '@/services/gmailMailboxLock';
import { isPollableSource, POLL_CATCH_UP_OPTIONS, type CatchUpOptions } from '@/integrations/adapters/google/mailboxPoll';
import { config } from '@/config/env';
import { toGooglePlayErrorResponse } from '@/integrations/adapters/social-media/google-play/client';
import { db } from '@/database/client';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import { isPlainAddress } from '@/services/dlResolver';
import { isCallProviderSourceType } from '@/services/telephony/callProviderIds';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

const externalSourceRepo = new ExternalSourceRepository();

// How long a reconnect catch-up waits for a poll of the same mailbox to finish.
const MAILBOX_LOCK_WAIT_MS = 60_000;
// A manual fetch must run, so it waits longer.
const FETCH_LOCK_WAIT_MS = 5 * 60_000;

const DL_MEMBER_SYNC_SOURCE = /^(google|microsoft)-dl-sync--/;

function isDlMemberSyncSource(sourceName: string): boolean {
  return DL_MEMBER_SYNC_SOURCE.test(sourceName);
}

class EmailFetchWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await emailFetchQueue.initialize();

    const queue = emailFetchQueue.getQueue();

    queue.process('refetch', 1, async (job) => {
      return this.inJobWorkspace(job.data, async () => await this.processJob(job as Bull.Job<EmailFetchJobData>));
    });
    queue.process('social-media-refetch', 1, async (job) => {
      return this.inJobWorkspace(job.data, async () => await this.processSocialMediaJob(job as Bull.Job<SocialMediaFetchJobData>));
    });

    queue.process('cursor-catchup', 1, async (job: Bull.Job<EmailFetchQueueJobData>) => {
      return this.inJobWorkspace(job.data, async () => await this.processCursorCatchup(job as Bull.Job<CursorCatchupJobData>));
    });

    // Call pulls sleep 31s between Ozonetel requests; a separate job name keeps them from queueing behind email refetches.
    queue.process('ozonetel-refetch', 1, async (job) => {
      return this.inJobWorkspace(job.data, async () => await this.processJob(job as Bull.Job<EmailFetchJobData>));
    });

    queue.on('failed', (job, err) => {
      const source = 'sourceId' in job.data ? job.data.sourceId : job.data.sourceIds.join(',');
      logger.error(
        `[EMAIL-FETCH-WORKER] Job ${job.id} (${job.name}) failed — source ${source}:`,
        err,
      );

      if ('sourceIds' in job.data) {
        void this.notifySocialMediaFailure(job.data, err);
      } else if (job.name === 'refetch' || job.name === 'ozonetel-refetch') {
        void this.notifyFailure(job.data as EmailFetchJobData, err);
      }
    });

    this.isInitialized = true;
    logger.info('[EMAIL-FETCH-WORKER] Started, ready to process jobs');
  }

  private async processCursorCatchup(
    job: Bull.Job<CursorCatchupJobData>,
  ): Promise<void> {
    if (config.google.pubsubDeliveryMode !== 'poll') {
      await this.runCursorCatchup(job);
      return;
    }
    // In poll mode the poller syncs the same mailbox, so take its lock.
    const run = await runExclusiveMailboxSync(
      job.data.sourceId,
      shouldContinue => this.runCursorCatchup(job, { ...POLL_CATCH_UP_OPTIONS, shouldContinue }),
      { waitMs: MAILBOX_LOCK_WAIT_MS },
    );
    if (!run.acquired) {
      logger.info('[EMAIL-FETCH-WORKER] Catchup: the poller is syncing this mailbox — skipping', {
        sourceId: job.data.sourceId,
      });
    }
  }

  private async runCursorCatchup(
    job: Bull.Job<CursorCatchupJobData>,
    options?: CatchUpOptions,
  ): Promise<void> {
    const { sourceId, watchHistoryId, requesterUserId } = job.data;
    if (!/^\d+$/.test(watchHistoryId)) {
      logger.warn(`[EMAIL-FETCH-WORKER] Catchup: invalid watchHistoryId on job ${job.id} — skipping`);
      return;
    }
    const source = await externalSourceRepo.findById(sourceId);
    if (!source || !source.isActive) {
      logger.warn(`[EMAIL-FETCH-WORKER] Catchup: source ${sourceId} missing or inactive — skipping`);
      return;
    }

    const { workspaceId, channelId } = source;
    if (!workspaceId) {
      logger.error(`[EMAIL-FETCH-WORKER] Catchup: source has no workspace — skipping`, {
        sourceId,
        sourceName: source.name,
      });
      return;
    }

    const cursor = source.lastSyncCursor;
    if (!cursor) {
      await seedSyncCursor({
        source,
        seedHistoryId: watchHistoryId,
        reason: 'no-cursor',
        requesterUserId,
      });
      return;
    }

    const adapter = adapterRegistry.getAdapter(source.sourceType);
    try {
      const result = await catchUpEmailSource(workspaceId, source, adapter, cursor, options);

      logger.info(
        `[EMAIL-FETCH-WORKER] Catchup done — source ${source.name}: processed=${result.processed} new=${result.newTickets} skipped=${result.skipped} errors=${result.errors?.length ?? 0}`,
      );

      if (result.newTickets > 0 && requesterUserId && channelId) {
        await this.notifySuccess(
          { sourceId, workspaceId, channelId, requesterUserId },
          result,
        );
      }
    } catch (error) {
      if (getHttpStatus(error) !== 404) {
        logger.warn(`[EMAIL-FETCH-WORKER] Catchup failed transiently — retrying`, {
          sourceId,
          sourceName: source.name,
          status: getHttpStatus(error),
        });
        throw error;
      }
      await seedSyncCursor({
        source,
        seedHistoryId: watchHistoryId,
        reason: 'cursor-expired',
        requesterUserId,
      });
    }
  }

  private async processJob(job: Bull.Job<EmailFetchJobData>): Promise<void> {
    const { sourceId, channelId, startDate, endDate, targetChannelId, dlEmail } = job.data;
    logger.info(
      `[EMAIL-FETCH-WORKER] Processing job ${job.id} — source ${sourceId} (channel ${channelId})`,
    );

    const sourceRepo = new ExternalSourceRepository();
    const source = await sourceRepo.findById(sourceId);
    if (!source || !source.isActive) {
      logger.warn(
        `[EMAIL-FETCH-WORKER] Source ${sourceId} missing or inactive — skipping`,
      );
      return;
    }
    if (source.workspaceId !== job.data.workspaceId) {
      logger.warn(
        `[EMAIL-FETCH-WORKER] Source ${sourceId} is not in workspace ${job.data.workspaceId} — skipping`,
      );
      return;
    }
    if (targetChannelId) {
      const target = await db.channel.findUnique({
        where: { id: targetChannelId },
        select: { workspaceId: true },
      });
      if (!target || target.workspaceId !== source.workspaceId) {
        logger.warn(
          `[EMAIL-FETCH-WORKER] Target channel ${targetChannelId} is not in the source workspace — skipping`,
        );
        return;
      }
    }
    if (dlEmail && !isPlainAddress(dlEmail)) {
      logger.warn(`[EMAIL-FETCH-WORKER] Invalid DL address on job ${job.id} — skipping`);
      return;
    }
    const isDlMemberSync = isDlMemberSyncSource(source.name);

    const adapter = adapterRegistry.getAdapter(source.sourceType);
    if (!adapter.refetch) {
      logger.warn(
        `[EMAIL-FETCH-WORKER] Adapter ${source.name} does not support fetch — skipping`,
      );
      return;
    }

    const options =
      startDate && endDate
        ? {
            startDate,
            endDate,
            ...(targetChannelId && { targetChannelId }),
            ...(dlEmail && { dlEmail }),
          }
        : undefined;
    let result: Awaited<ReturnType<NonNullable<typeof adapter.refetch>>>;
    try {
      // Background job → open a tenant scope from the source's workspaceId so ingested
      // emails/drafts/assignments get workspaceId stamped instead of leaking NULL.
      const fetch = () => refetchEmailSource(source.workspaceId, adapter, source, options);
      if (config.google.pubsubDeliveryMode === 'poll' && isPollableSource(source)) {
        // A poll in the middle could open a second ticket for a thread this is importing.
        const run = await runExclusiveMailboxSync(source.id, fetch, { waitMs: FETCH_LOCK_WAIT_MS });
        if (!run.acquired) throw new Error('This mailbox is still syncing. Try the fetch again in a few minutes.');
        result = run.value;
      } else {
        result = await fetch();
      }
    } catch (error) {
      if (isDlMemberSync && this.isFinalAttempt(job)) {
        await this.cleanupDlMemberSyncSource(source.id, source.workspaceId);
      }
      throw error;
    }

    logger.info(
      `[EMAIL-FETCH-WORKER] Job ${job.id} done — processed=${result.processed} new=${result.newTickets} skipped=${result.skipped} errors=${result.errors?.length ?? 0}`,
    );

    await this.notifySuccess(job.data, result, isCallProviderSourceType(source.sourceType) ? 'call' : 'email');

    if (isDlMemberSync) {
      await this.cleanupDlMemberSyncSource(source.id, source.workspaceId);
    }
  }

  private async processSocialMediaJob(
    job: Bull.Job<SocialMediaFetchJobData>,
  ): Promise<void> {
    const { sourceIds, channelId, workspaceId, startDate, endDate } = job.data;
    const backfill =
      startDate && endDate
        ? { startDate: new Date(startDate), endDate: new Date(endDate) }
        : undefined;
    logger.info(
      `[EMAIL-FETCH-WORKER] Processing review sync job ${job.id} — channel ${channelId}`,
    );

    const { synced, busy } = await syncSocialMediaSources(workspaceId, sourceIds, backfill);

    logger.info(
      `[EMAIL-FETCH-WORKER] Review sync job ${job.id} done — new=${synced} busy=${busy.length}`,
    );
    await this.notifySocialMediaSuccess(job.data, synced, busy);
  }

  /**
   * Runs a job in its workspace: the one it names, else its source's. A job with neither runs
   * unscoped and fails as before.
   */
  private async inJobWorkspace<T>(data: EmailFetchQueueJobData, fn: () => Promise<T>): Promise<T> {
    const named = 'workspaceId' in data && typeof data.workspaceId === 'string' ? data.workspaceId : null;
    const workspaceId =
      named ??
      ('sourceId' in data
        ? await resolveWorkspaceIdFromModel(db, 'externalSource', { id: data.sourceId }).catch(() => null)
        : null);
    if (!workspaceId) return fn();
    return asService(
      ['ExternalSource', 'Channel', 'User', 'Ticket', 'Message'],
      'email fetch worker: refetch or catch up one source, in its workspace',
      'email-fetch-worker',
      workspaceId,
      fn,
    );
  }

  private isFinalAttempt(job: Bull.Job<EmailFetchJobData>): boolean {
    const maxAttempts = job.opts.attempts ?? 1;
    return job.attemptsMade + 1 >= maxAttempts;
  }

  private async requesterInWorkspace(data: { requesterUserId: string; workspaceId: string }): Promise<boolean> {
    const user = await db.user.findFirst({
      where: { id: data.requesterUserId, workspaceId: data.workspaceId },
      select: { id: true },
    });
    if (!user) {
      logger.warn('[EMAIL-FETCH-WORKER] Requester is not in the job workspace — skipping notification', {
        requesterUserId: data.requesterUserId,
        workspaceId: data.workspaceId,
      });
    }
    return Boolean(user);
  }

  private async cleanupDlMemberSyncSource(sourceId: string, workspaceId: string): Promise<void> {
    try {
      await db.externalSource.updateMany({
        where: { id: sourceId, workspaceId },
        data: { isActive: false, credentials: '' },
      });
      logger.info('[EMAIL-FETCH-WORKER] Deactivated temporary DL member sync source', { sourceId });
    } catch (cleanupErr) {
      logger.warn('[EMAIL-FETCH-WORKER] Failed to deactivate DL sync source', {
        sourceId,
        error: cleanupErr,
      });
    }
  }

  private async notifySuccess(
    data: EmailFetchJobData,
    result: { processed: number; newTickets: number; skipped: number; errors?: string[]; partial?: boolean },
    noun: 'email' | 'call' = 'email',
  ): Promise<void> {
    if (!(await this.requesterInWorkspace(data))) return;
    try {
      const newCount = result.newTickets;
      const skipped = result.skipped;
      const isMemberSync = data.isDlMemberSync;
      const errors = result.errors ?? [];
      const nothingLanded = newCount === 0 && skipped === 0 && errors.length > 0;
      // A failed Ozonetel request drops a whole day of calls, so the user must not read "up to date".
      const failedCount = noun === 'call' ? errors.length : 0;
      const failedNote = failedCount > 0
        ? ` ${failedCount} failed, so some calls may be missing. First error: ${errors[0]}`
        : '';
      const title = isMemberSync
        ? (newCount > 0
          ? `Synced ${newCount} older ${newCount === 1 ? 'email' : 'emails'} from DL member`
          : 'No older emails found to sync')
        : failedCount > 0 && newCount === 0
          ? 'Call fetch finished with errors'
        : nothingLanded
          ? 'Fetch completed but imported nothing — check the source configuration'
          : result.partial
            ? (newCount > 0
              ? `Partially fetched ${newCount} new ${newCount === 1 ? noun : `${noun}s`} — rerun Fetch to continue`
              : 'Partially fetched — rerun Fetch to continue')
            : (newCount > 0
              ? `Fetched ${newCount} new ${newCount === 1 ? noun : `${noun}s`}`
              : noun === 'call' ? 'Calls are up to date' : 'Inbox is up to date');
      const message = isMemberSync
        ? (newCount > 0
          ? `${newCount} new, ${skipped} already existed.`
          : `All ${skipped} emails were already in the desk.`)
        : failedCount > 0
          ? `${newCount} new, ${skipped} already imported.${failedNote}`
        : nothingLanded
          // The first error carries the offending field path, which is what an
          // operator needs — a count alone sends them to the logs.
          ? `${errors.length} ${errors.length === 1 ? 'problem' : 'problems'}: ${errors[0]}`
          : (newCount > 0
            ? `${newCount} new, ${skipped} already imported.${errors.length > 0 ? ` ${errors.length} skipped with errors.` : ''}`
            : `${skipped} ${noun}s were already imported.${errors.length > 0 ? ` ${errors.length} skipped with errors.` : ''}`);

      await notificationService.sendNotification(
        data.requesterUserId,
        NotificationType.EMAIL_FETCH_COMPLETED,
        title,
        message,
        {
          channelId: data.channelId,
          sourceId: data.sourceId,
          processed: result.processed,
          newTickets: newCount,
          skipped,
          errorCount: result.errors?.length ?? 0,
        },
        `/${data.workspaceId}/support/${data.channelId}`,
      );
    } catch (err) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to publish completion notification:', err);
    }

    try {
      await activityService.createActivity({
        userId: data.requesterUserId,
        actorAction: 'email_fetch_completed',
        actionSource: 'channel',
        actionSourceId: data.channelId,
        channelId: data.channelId,
        actorId: data.requesterUserId,
        classification: ActivityClassification.FYI,
      });
    } catch (err) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to write completion activity:', err);
    }
  }

  private async notifyFailure(data: EmailFetchJobData, err: Error): Promise<void> {
    if (!(await this.requesterInWorkspace(data))) return;
    try {
      const raw = err?.message ?? String(err);
      const needsReauth = /invalid_grant|unauthorized_client|invalid_token/i.test(raw);
      await notificationService.sendNotification(
        data.requesterUserId,
        NotificationType.EMAIL_FETCH_FAILED,
        'Email fetch failed',
        needsReauth
          ? 'The connected account requires re-authorization. Please reconnect.'
          : raw.substring(0, 200),
        {
          channelId: data.channelId,
          sourceId: data.sourceId,
          needsReauth,
        },
        `/${data.workspaceId}/support/${data.channelId}`,
      );
    } catch (notifyErr) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to publish failure notification:', notifyErr);
    }

    try {
      await activityService.createActivity({
        userId: data.requesterUserId,
        actorAction: 'email_fetch_failed',
        actionSource: 'channel',
        actionSourceId: data.channelId,
        channelId: data.channelId,
        actorId: data.requesterUserId,
        classification: ActivityClassification.ACTIONABLE,
      });
    } catch (activityErr) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to write failure activity:', activityErr);
    }
  }

  private async isFacebookFetch(data: SocialMediaFetchJobData): Promise<boolean> {
    const facebookSources = await db.externalSource.count({
      where: { id: { in: data.sourceIds }, sourceType: ExternalSourcePlatform.FACEBOOK },
    });
    return facebookSources > 0;
  }

  private async notifySocialMediaSuccess(
    data: SocialMediaFetchJobData,
    synced: number,
    busy: string[],
  ): Promise<void> {
    try {
      // This job also serves Facebook desks, which hold messages, comments and mentions.
      const isFacebook = await this.isFacebookFetch(data);
      const item = isFacebook ? 'Facebook item' : 'review interaction';
      const skipped = busy.length
        ? ` ${busy.length} account${busy.length === 1 ? ' was' : 's were'} skipped: ${busy[0]}`
        : '';
      await notificationService.sendNotification(
        data.requesterUserId,
        NotificationType.EMAIL_FETCH_COMPLETED,
        synced > 0
          ? `Fetched ${synced} new ${item}${synced === 1 ? '' : 's'}`
          : busy.length
            ? 'Some accounts were not fetched'
            : isFacebook
              ? 'Facebook desk is up to date'
              : 'Reviews are up to date',
        synced > 0
          ? `${synced} new ${item}${synced === 1 ? '' : 's'} added to the desk.${skipped}`
          : `No new ${item}s were found.${skipped}`,
        {
          channelId: data.channelId,
          sourceCount: data.sourceIds.length,
          synced,
        },
        `/${data.workspaceId}/support/${data.channelId}`,
      );
    } catch (error) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to publish review sync completion notification', {
        error,
      });
    }
  }

  private async notifySocialMediaFailure(
    data: SocialMediaFetchJobData,
    error: Error,
  ): Promise<void> {
    try {
      await notificationService.sendNotification(
        data.requesterUserId,
        NotificationType.EMAIL_FETCH_FAILED,
        (await this.isFacebookFetch(data)) ? 'Facebook fetch failed' : 'Review fetch failed',
        (toGooglePlayErrorResponse(error)?.error ?? error.message).substring(0, 400),
        {
          channelId: data.channelId,
          sourceCount: data.sourceIds.length,
        },
        `/${data.workspaceId}/support/${data.channelId}`,
      );
    } catch (notificationError) {
      logger.error('[EMAIL-FETCH-WORKER] Failed to publish review sync failure notification', {
        error: notificationError,
      });
    }
  }

  async shutdown(): Promise<void> {
    await emailFetchQueue.close();
    this.isInitialized = false;
    logger.info('[EMAIL-FETCH-WORKER] Shut down');
  }
}

export const emailFetchWorker = new EmailFetchWorker();
