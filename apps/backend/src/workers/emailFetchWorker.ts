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
import type { RefetchResult } from '@/integrations/core/baseRefetch';
import { readParkedWindow } from '@/integrations/adapters/app-desk/resumeCursor';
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

const externalSourceRepo = new ExternalSourceRepository();

// How long a reconnect catch-up waits for a poll of the same mailbox to finish.
const MAILBOX_LOCK_WAIT_MS = 60_000;
// A manual fetch must run, so it waits longer.
const FETCH_LOCK_WAIT_MS = 5 * 60_000;

// A history pull runs as a series of jobs of about this length, each continuing
// from the position the last one saved. Short jobs give the worker slot back to
// other fetches between slices, and a deploy interrupts one slice, not the pull.
const FETCH_SLICE_MS = 5 * 60_000;
// Safety limit on one pull. A healthy pull never gets near it; one that does is
// stopped with its position kept, so fetching the range again continues.
const MAX_PAGES_PER_FETCH = 20_000;

const DL_MEMBER_SYNC_SOURCE = /^(google|microsoft)-dl-sync--/;

function isDlMemberSyncSource(sourceName: string): boolean {
  return DL_MEMBER_SYNC_SOURCE.test(sourceName);
}

class EmailFetchWorker {
  private isInitialized = false;
  // Running slices; aborted on shutdown so each ends at its next page.
  private readonly activeSlices = new Set<AbortController>();

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await emailFetchQueue.initialize();

    const queue = emailFetchQueue.getQueue();

    queue.process('refetch', 1, async (job) => {
      return this.processJob(job as Bull.Job<EmailFetchJobData>);
    });
    queue.process('social-media-refetch', 1, async (job) => {
      return this.processSocialMediaJob(job as Bull.Job<SocialMediaFetchJobData>);
    });

    queue.process('cursor-catchup', 1, async (job: Bull.Job<EmailFetchQueueJobData>) => {
      return this.processCursorCatchup(job as Bull.Job<CursorCatchupJobData>);
    });

    // Call pulls sleep 31s between Ozonetel requests; a separate job name keeps them from queueing behind email refetches.
    queue.process('ozonetel-refetch', 1, async (job) => {
      return this.processJob(job as Bull.Job<EmailFetchJobData>);
    });

    queue.on('failed', (job: Bull.Job<EmailFetchQueueJobData> | null, err) => {
      // Bull passes null for a job that stalled out and was removed with it.
      if (!job) {
        logger.error('[EMAIL-FETCH-WORKER] A removed job failed:', err);
        return;
      }
      const source = 'sourceId' in job.data ? job.data.sourceId : job.data.sourceIds.join(',');
      logger.error(
        `[EMAIL-FETCH-WORKER] Job ${job.id} (${job.name}) failed — source ${source}:`,
        err,
      );

      if ('sourceIds' in job.data) {
        void this.notifySocialMediaFailure(job.data, err);
      } else if (job.name === 'refetch' || job.name === 'ozonetel-refetch') {
        if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
          void this.notifyFailure(job.data as EmailFetchJobData, err);
        }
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

    const sliceControl = new AbortController();
    const options =
      startDate && endDate
        ? {
            startDate,
            endDate,
            ...(targetChannelId && { targetChannelId }),
            ...(dlEmail && { dlEmail }),
            slice: { endsAt: Date.now() + FETCH_SLICE_MS, signal: sliceControl.signal },
          }
        : undefined;
    let result: RefetchResult;
    this.activeSlices.add(sliceControl);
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
    } finally {
      this.activeSlices.delete(sliceControl);
    }

    if (result.sliceEnded) {
      const pages = (job.data.slice?.pages ?? 0) + (result.pages ?? 0);
      if (pages < MAX_PAGES_PER_FETCH) {
        await this.enqueueNextSlice(job, pages);
        return;
      }
      logger.warn(`[EMAIL-FETCH-WORKER] Pull hit the ${MAX_PAGES_PER_FETCH}-page safety limit`, { sourceId, pages });
      result = {
        ...result,
        stopped: {
          kind: 'resumable',
          reason: `it reached ${MAX_PAGES_PER_FETCH.toLocaleString('en-US')} pages, the safety limit for one fetch`,
        },
      };
    }

    logger.info(
      `[EMAIL-FETCH-WORKER] Job ${job.id} done — processed=${result.processed} new=${result.newTickets} skipped=${result.skipped} errors=${result.totalErrors ?? result.errors?.length ?? 0}`,
    );

    await this.notifySuccess(job.data, result, isCallProviderSourceType(source.sourceType) ? 'call' : 'email');

    if (isDlMemberSync) {
      await this.cleanupDlMemberSyncSource(source.id, source.workspaceId);
    }
  }

  /** Queue the next slice of a pull; it continues from the position just saved. */
  private async enqueueNextSlice(job: Bull.Job<EmailFetchJobData>, pages: number): Promise<void> {
    const rootJobId = job.data.slice?.rootJobId ?? String(job.id);
    const number = (job.data.slice?.number ?? 1) + 1;
    await emailFetchQueue.getQueue().add(
      job.name,
      { ...job.data, slice: { number, rootJobId, pages } },
      { jobId: `${rootJobId}-slice-${number}`, removeOnComplete: true, removeOnFail: true },
    );
    logger.info(`[EMAIL-FETCH-WORKER] Job ${job.id} queued slice ${number} of its pull`, {
      sourceId: job.data.sourceId,
      pages,
    });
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
    result: Pick<RefetchResult, 'processed' | 'newTickets' | 'skipped' | 'errors' | 'totalErrors' | 'stopped'>,
    noun: 'email' | 'call' = 'email',
  ): Promise<void> {
    if (!(await this.requesterInWorkspace(data))) return;
    try {
      const newCount = result.newTickets;
      const skipped = result.skipped;
      const isMemberSync = data.isDlMemberSync;
      const errors = result.errors ?? [];
      // errors holds only a sample once a pull spans slices; totalErrors is the real count.
      const errorCount = result.totalErrors ?? errors.length;
      const nothingLanded = newCount === 0 && skipped === 0 && errorCount > 0;
      // A failed Ozonetel request drops a whole day of calls, so the user must not read "up to date".
      const failedCount = noun === 'call' ? errorCount : 0;
      const failedNote = failedCount > 0
        ? ` ${failedCount} failed, so some calls may be missing. First error: ${errors[0]}`
        : '';
      const stopped = !isMemberSync && failedCount === 0 ? result.stopped : undefined;
      const title = isMemberSync
        ? (newCount > 0
          ? `Synced ${newCount} older ${newCount === 1 ? 'email' : 'emails'} from DL member`
          : 'No older emails found to sync')
        : failedCount > 0 && newCount === 0
          ? 'Call fetch finished with errors'
        : stopped
          ? (stopped.kind === 'config-error'
            ? 'Fetch stopped — check the app’s fetch configuration'
            : 'Fetch stopped partway')
        : nothingLanded
          ? 'Fetch completed but imported nothing — check the source configuration'
          : (newCount > 0
            ? `Fetched ${newCount} new ${newCount === 1 ? noun : `${noun}s`}`
            : noun === 'call' ? 'Calls are up to date' : 'Inbox is up to date');
      const message = isMemberSync
        ? (newCount > 0
          ? `${newCount} new, ${skipped} already existed.`
          : `All ${skipped} emails were already in the desk.`)
        : failedCount > 0
          ? `${newCount} new, ${skipped} already imported.${failedNote}`
        : stopped
          ? `${newCount} new, ${skipped} already imported so far. ${
            stopped.kind === 'resumable'
              ? 'Fetch the same range again to continue from where it stopped.'
              : stopped.kind === 'restart'
                ? 'Fetch again later.'
                : 'Fix the configuration, then fetch again.'
          } Reason: ${stopped.reason}`
        : nothingLanded
          // The first error carries the offending field path, which is what an
          // operator needs — a count alone sends them to the logs.
          ? `${errorCount} ${errorCount === 1 ? 'problem' : 'problems'}: ${errors[0]}`
          : (newCount > 0
            ? `${newCount} new, ${skipped} already imported.${errorCount > 0 ? ` ${errorCount} skipped with errors.` : ''}`
            : `${skipped} ${noun}s were already imported.${errorCount > 0 ? ` ${errorCount} skipped with errors.` : ''}`);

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
          errorCount,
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

  /** Whether a failed pull left a saved position the same range will continue from. */
  private async leftSavedProgress(data: EmailFetchJobData): Promise<boolean> {
    if (!data.startDate || !data.endDate) return false;
    try {
      const source = await externalSourceRepo.findById(data.sourceId);
      return !!source && readParkedWindow(source, data.startDate, data.endDate) !== null;
    } catch (error) {
      logger.warn('[EMAIL-FETCH-WORKER] Could not check for saved progress', { sourceId: data.sourceId, error });
      return false;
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
          : (await this.leftSavedProgress(data))
            ? `${raw.substring(0, 200)} Fetching the same range again continues from where it stopped.`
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
    // Running pulls end at their next page and queue their next slice before
    // close() stops taking jobs, so a deploy doesn't cut one off mid-page.
    this.activeSlices.forEach(control => control.abort());
    await emailFetchQueue.close();
    this.isInitialized = false;
    logger.info('[EMAIL-FETCH-WORKER] Shut down');
  }
}

export const emailFetchWorker = new EmailFetchWorker();
