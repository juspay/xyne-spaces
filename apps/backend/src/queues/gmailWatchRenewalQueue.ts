/**
 * Gmail Watch Renewal Queue
 *
 * Brute-force daily renewal of every active Google ExternalSource's Gmail
 * watch. Gmail watches expire in ≤7 days; without periodic renewal, Pub/Sub
 * notifications for that mailbox stop arriving. `users.watch()` is idempotent
 * — re-calling on a healthy watch just resets its expiration, so re-calling
 * daily for every source is safe and cheap.
 *
 * Schedule: GMAIL_WATCH_RENEWAL_CRON (default '0 3 * * *' = daily 03:00 UTC).
 * Multi-pod safe via BullMQ/Redis distributed locks — exactly one pod picks
 * up each scheduled fire.
 */

import Bull from 'bull';
import { renewAllGmailWatchesAcrossWorkspaces } from '@/bypassAcl/queueServices';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';

const TAG = '[GmailWatchRenewal]';
const GMAIL_WATCH_RENEWAL_CRON =
  config.cron.gmailWatchRenewal;

class GmailWatchRenewalQueue {
  private queue: Bull.Queue | null = null;
  private workerInitialized = false;

  private async ensureQueue(): Promise<Bull.Queue> {
    if (this.queue) return this.queue;

    this.queue = new Bull('gmail-watch-renewal', {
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

  async initialize(): Promise<void> {
    const queue = await this.ensureQueue();
    if (this.workerInitialized) return;

    queue.process('renew-all', async () => {
      await renewAllGmailWatchesAcrossWorkspaces();
    });

    queue.on('failed', (job, err) => {
      logger.error(`${TAG} Job failed`, {
        jobName: job.name,
        jobId: job.id,
        error: err.message,
      });
    });

    queue.on('error', err => {
      logger.error(`${TAG} Queue error`, err);
    });

    // Re-register the repeatable cleanly across restarts. If the cron is
    // changed via env between deploys, this ensures the new schedule wins.
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === 'renew-all') {
        await queue.removeRepeatableByKey(job.key);
      }
    }

    await queue.add(
      'renew-all',
      {},
      {
        repeat: { cron: GMAIL_WATCH_RENEWAL_CRON },
        jobId: 'gmail-watch-renewal-repeatable',
      },
    );

    // Enqueue a delayed one-off run so we don't wait up to 24h after a deploy
    // for the first renewal — but give the app ~30s to finish boot first so
    // the renewal doesn't race with DB/Redis/queue init. renewGmailWatch is
    // idempotent, so this is safe to schedule on every restart.
    await queue.add('renew-all', {}, { delay: 30_000 });

    this.workerInitialized = true;
    logger.info(
      `${TAG} Queue initialized (${GMAIL_WATCH_RENEWAL_CRON}), immediate first run enqueued`,
    );
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }
    this.workerInitialized = false;
  }
}

export const gmailWatchRenewalQueue = new GmailWatchRenewalQueue();
