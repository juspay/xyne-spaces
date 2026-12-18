/**
 * Google Calendar Sync Queue
 *
 * Two distinct sync modes:
 *  1. FULL SYNC — Fetches next 30 days, compares with DB, upserts all, and cancels ones not
 *                 in the 30-day window. Enqueued by user-triggered sync and by watch setup.
 *  2. INCREMENTAL SYNC — Triggered by webhook push. Uses syncToken to fetch only changes
 *                        from Google, upserts ONLY changed events, never touches other calls.
 *
 * Both run in the worker process only (ENABLE_CALENDAR_SYNC_WORKER); the API is a
 * pure producer. There is deliberately no in-process "sync now" helper: an API-only
 * environment that synced locally would write calls rows the owning environment
 * also writes, which collides on the unique index once data moves between them.
 */

import Bull from 'bull';
import { createHash } from 'crypto';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { CALENDAR_INCREMENTAL_CONTINUATION_DELAY_MS } from '@/services/calendarSyncConfig';
import {
  runGoogleCalendarIncrementalSyncJob,
  runGoogleCalendarManualSyncJob,
  type GoogleCalendarSyncJobData as CalendarSyncJobData,
} from '@/bypassAcl/queueServices';

const TAG = '[CALENDAR_SYNC][GOOGLE][QUEUE]';

type EnqueueIncrementalSyncOptions = {
  delayMs?: number;
  jobIdSuffix?: string;
};

function continuationJobId(sourceId: string, pageToken: string): string {
  const tokenHash = createHash('sha1').update(pageToken).digest('hex');
  return `google-calendar-incremental-${sourceId}-${tokenHash}`;
}

/**
 * Bull refuses to create a new job when a job with the same jobId already
 * exists in a terminal state (failed/completed) that hasn't been removed.
 * Since our jobIds are deterministic per sourceId (by design, to serialize
 * access to the Google syncToken cursor), a single exhausted-retries failure
 * would otherwise permanently block every future sync for that source.
 * Clear out any dead job for this id before adding a fresh one.
 */
async function clearDeadJobForReenqueue(queue: Bull.Queue, jobId: string): Promise<void> {
  try {
    const existing = await queue.getJob(jobId);
    if (!existing) return;
    if ((await existing.isFailed()) || (await existing.isCompleted())) {
      await existing.remove();
      logger.warn(`${TAG} Cleared stale job before re-enqueue`, { jobId });
    }
  } catch (err) {
    logger.warn(`${TAG} Failed to check/clear stale job before re-enqueue`, {
      jobId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// QUEUE SETUP
// ═══════════════════════════════════════════════════════════════════════════════

class GoogleCalendarSyncQueue {
  private queue: Bull.Queue | null = null;
  private processorRegistered = false;

  private async ensureQueue(): Promise<Bull.Queue> {
    if (this.queue) return this.queue;

    this.queue = new Bull('google-calendar-sync', {
      redis: {
        ...redisService.getRedisConfig(),
        lazyConnect: false,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    });

    return this.queue;
  }

  /**
   * Producer-side setup: connect to the queue so jobs can be enqueued.
   * Called in both the API and the worker. Deliberately registers no
   * processor — draining happens in the worker process only, via
   * startProcessing() behind ENABLE_CALENDAR_SYNC_WORKER.
   */
  async initialize(): Promise<void> {
    await this.ensureQueue();
    logger.info(`${TAG} Sync queue initialized (producer)`);
  }

  /**
   * Register the job processors. Worker process only; call after initialize().
   * The webhook route (API) enqueues; the work itself — Google API paging,
   * event upserts, syncToken bookkeeping — runs here, off the request path.
   */
  async startProcessing(): Promise<void> {
    const queue = await this.ensureQueue();
    if (this.processorRegistered) return;

    queue.process('manual-sync', async (job) => await runGoogleCalendarManualSyncJob(job.data as CalendarSyncJobData));

    queue.process('incremental-sync', async (job) => {
      const continuation = await runGoogleCalendarIncrementalSyncJob(job.data as CalendarSyncJobData);
      if (continuation) {
        const continuationId = continuationJobId(continuation.sourceId, continuation.pageToken);
        await clearDeadJobForReenqueue(queue, continuationId);
        logger.info(`${TAG} Scheduling incremental continuation`, {
          sourceId: continuation.sourceId,
          delayMs: CALENDAR_INCREMENTAL_CONTINUATION_DELAY_MS,
        });
        await queue.add('incremental-sync', continuation, {
          jobId: continuationId,
          delay: CALENDAR_INCREMENTAL_CONTINUATION_DELAY_MS,
        });
      }
    });

    queue.on('failed', (job, err) => {
      logger.error(`${TAG} Sync job failed`, {
        jobName: job.name,
        jobId: job.id,
        sourceId: job.data?.sourceId,
        error: err.message,
      });
    });

    this.processorRegistered = true;
    logger.info(`${TAG} Sync queue processors registered`);
  }

  async enqueueManualSync(sourceId: string): Promise<void> {
    const queue = await this.ensureQueue();
    const jobId = `google-calendar-manual-${sourceId}`;
    await clearDeadJobForReenqueue(queue, jobId);
    await queue.add(
      'manual-sync',
      { sourceId },
      { jobId }
    );
  }

  async enqueueIncrementalSync(
    sourceId: string,
    options?: EnqueueIncrementalSyncOptions
  ): Promise<void> {
    const queue = await this.ensureQueue();
    const jobIdSuffix = options?.jobIdSuffix ? `-${options.jobIdSuffix}` : '';
    const jobId = `google-calendar-incremental-${sourceId}${jobIdSuffix}`;
    await clearDeadJobForReenqueue(queue, jobId);
    await queue.add(
      'incremental-sync',
      { sourceId },
      {
        jobId,
        delay: options?.delayMs ?? 0,
      }
    );
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.processorRegistered = false;
    }
  }
}

export const googleCalendarSyncQueue = new GoogleCalendarSyncQueue();

export async function enqueueGoogleCalendarManualSync(sourceId: string): Promise<void> {
  await googleCalendarSyncQueue.enqueueManualSync(sourceId);
}
