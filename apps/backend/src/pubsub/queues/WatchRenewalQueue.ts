/**
 * Unified Watch Renewal Queue
 *
 * Single Bull queue that renews ALL watch/subscription types:
 * - Gmail watches (via Pub/Sub)
 * - Google Calendar webhook watches
 * - Microsoft Calendar webhook subscriptions
 *
 * Replaces: gmailWatchRenewalQueue.ts + calendarRenewalQueue.ts
 */

import Bull from 'bull';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { pubSubWatchService } from '../index';
import { config as appConfig } from '@/config/env';
import { addJobInEveryWorkspace } from '@/bypassAcl/jobFanOutServices';
import { renewExpiringWatchesInWorkspace } from '@/bypassAcl/appCoreServices';

const TAG = '[WatchRenewalQueue]';

function renewalTag(providerType: string): string {
  if (providerType === 'google-calendar') return '[CALENDAR_SYNC][GOOGLE][WATCH_RENEWAL]';
  if (providerType === 'microsoft-calendar') {
    return '[CALENDAR_SYNC][MICROSOFT][WATCH_RENEWAL]';
  }
  return TAG;
}

type RenewalConfig = { cron: string; defaultCron: string; withinMs: number };
type RenewalJobData = { providerType: string };
/** One workspace's renewal for one provider, queued by the provider's sweep. */
export type WorkspaceRenewalJobData = { providerType: string; workspaceId: string };

/** The per-provider sweeps (repeatable, every workspace): each only queues a renewal per workspace. */
export const WATCH_RENEWAL_QUEUE_NAME = 'watch-renewal';
/** One workspace's renewal: finding its expiring watches, renewing them, deactivating failures. */
export const WATCH_RENEWAL_WORKSPACE_QUEUE_NAME = 'watch-renewal-workspace';
const WORKSPACE_RENEWAL_JOB = 'renew-workspace';

// Renewal schedules per provider (cron expressions)
const RENEWAL_CONFIGS: Record<string, RenewalConfig> = {
  gmail: {
    cron: appConfig.cron.gmailWatchRenewal,
    defaultCron: '0 3 * * *',
    withinMs: 24 * 60 * 60 * 1000, // Renew daily (idempotent)
  },
  'google-calendar': {
    cron: appConfig.cron.calendarRenewal,
    defaultCron: '0 2 * * *',
    withinMs: 2 * 24 * 60 * 60 * 1000, // Renew within 2 days
  },
  'microsoft-calendar': {
    cron: appConfig.cron.calendarRenewal,
    defaultCron: '0 2 * * *',
    withinMs: 2 * 24 * 60 * 60 * 1000, // Renew within 2 days
  },
};

class WatchRenewalQueue {
  private queue: Bull.Queue | null = null;
  private workspaceQueue: Bull.Queue<WorkspaceRenewalJobData> | null = null;
  private workerInitialized = false;

  private ensureWorkspaceQueue(): Bull.Queue<WorkspaceRenewalJobData> {
    if (this.workspaceQueue) return this.workspaceQueue;
    this.workspaceQueue = new Bull<WorkspaceRenewalJobData>(WATCH_RENEWAL_WORKSPACE_QUEUE_NAME, {
      redis: {
        ...redisService.getRedisConfig(),
        lazyConnect: false,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    });
    return this.workspaceQueue;
  }

  private async ensureQueue(): Promise<Bull.Queue> {
    if (this.queue) return this.queue;

    this.queue = new Bull(WATCH_RENEWAL_QUEUE_NAME, {
      redis: {
        ...redisService.getRedisConfig(),
        lazyConnect: false,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    });

    return this.queue;
  }

  /**
   * Queues one renewal job per workspace for `providerType`, each from its workspace's scope.
   * The sweep itself reads and renews nothing.
   */
  private async queueProviderRenewal(providerType: string): Promise<number> {
    if (!RENEWAL_CONFIGS[providerType]) {
      logger.warn(`${renewalTag(providerType)} No renewal config for provider`, { providerType });
      return 0;
    }
    const workspaceQueue = this.ensureWorkspaceQueue();
    const bucket = Math.floor(Date.now() / 60_000);
    // One renewal per workspace and provider per minute, however many sweeps fire in it.
    return addJobInEveryWorkspace(workspaceQueue, 'watch-renewal', `watch renewal (${providerType})`, (workspaceId) => ({
      name: WORKSPACE_RENEWAL_JOB,
      data: { providerType, workspaceId } satisfies WorkspaceRenewalJobData,
      opts: { jobId: `watch-renewal-${providerType}-${workspaceId}-${bucket}` },
    }));
  }

  /** One workspace's renewal for `providerType`, in that workspace's scope. */
  private async runWorkspaceRenewal({ providerType, workspaceId }: WorkspaceRenewalJobData): Promise<{
    renewed: number;
    failed: number;
    deactivated: number;
  }> {
    const config = RENEWAL_CONFIGS[providerType];
    if (!config) {
      logger.warn(`${renewalTag(providerType)} No renewal config for provider`, { providerType });
      return { renewed: 0, failed: 0, deactivated: 0 };
    }
    return renewExpiringWatchesInWorkspace(providerType, config.withinMs, workspaceId);
  }

  async initialize(): Promise<void> {
    const queue = await this.ensureQueue();
    if (this.workerInitialized) return;

    queue.process('renew-provider', async (job) => {
      const { providerType } = job.data as RenewalJobData;
      const workspaces = await this.queueProviderRenewal(providerType);
      logger.info(`${renewalTag(providerType)} Queued provider renewal`, { providerType, workspaces });
    });

    // Backward-compatible processor for stale queued jobs from the old single-cron setup.
    queue.process('renew-all', async () => {
      for (const providerType of pubSubWatchService.getRegisteredTypes()) {
        await this.queueProviderRenewal(providerType);
      }
      logger.info(`${TAG} Queued renewal cycle`);
    });

    const workspaceQueue = this.ensureWorkspaceQueue();
    workspaceQueue.process(WORKSPACE_RENEWAL_JOB, async (job) => {
      const { providerType, workspaceId } = job.data;
      const startedAt = Date.now();
      const result = await this.runWorkspaceRenewal(job.data);
      logger.info(`${renewalTag(providerType)} Workspace renewal complete`, {
        providerType,
        workspaceId,
        durationMs: Date.now() - startedAt,
        result,
      });
    });
    workspaceQueue.on('failed', (job, err) => {
      logger.error(`${TAG} Workspace renewal failed`, {
        jobId: job.id,
        providerType: job.data?.providerType,
        workspaceId: job.data?.workspaceId,
        error: err.message,
      });
    });

    queue.on('failed', (job, err) => {
      logger.error(`${TAG} Job failed`, {
        jobName: job.name,
        jobId: job.id,
        error: err.message,
      });
    });

    queue.on('error', (err) => {
      logger.error(`${TAG} Queue error`, err);
    });

    // Clean up repeatable jobs and re-register (handles env changes)
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.name === 'renew-all' || job.name === 'renew-provider') {
        await queue.removeRepeatableByKey(job.key);
      }
    }

    const registeredTypes = pubSubWatchService.getRegisteredTypes();
    for (const providerType of registeredTypes) {
      const config = RENEWAL_CONFIGS[providerType];
      if (!config) {
        logger.warn(`${renewalTag(providerType)} Skipping provider without renewal config`, {
          providerType,
        });
        continue;
      }

      const jobId = `watch-renewal-${providerType}-repeatable`;
      try {
        await queue.add(
          'renew-provider',
          { providerType },
          {
            repeat: { cron: config.cron },
            jobId,
          }
        );
      } catch (err) {
        logger.error(
          `${renewalTag(providerType)} Failed to register provider cron, falling back to default`,
          {
            providerType,
            cron: config.cron,
            defaultCron: config.defaultCron,
            error: err instanceof Error ? err.message : String(err),
          }
        );
        await queue.add(
          'renew-provider',
          { providerType },
          {
            repeat: { cron: config.defaultCron },
            jobId,
          }
        );
      }

      // Delayed first run so we don't race with boot. Skipped for gmail:
      // renewal should only run on its cron schedule or via the manual
      // trigger endpoint, not on every deploy/restart.
      if (providerType !== 'gmail') {
        await queue.add(
          'renew-provider',
          { providerType },
          {
            delay: 30_000,
            jobId: `watch-renewal-${providerType}-initial`,
          }
        );
      }
    }

    this.workerInitialized = true;
    logger.info(
      `${TAG} Queue initialized, providers: [${pubSubWatchService.getRegisteredTypes().join(', ')}]`
    );
  }

  /** Manually enqueue an immediate renewal run for a provider (e.g. via an admin-triggered API call). */
  async triggerRenewalNow(providerType: string): Promise<void> {
    if (!RENEWAL_CONFIGS[providerType]) {
      throw new Error(`No renewal config for provider: ${providerType}`);
    }
    const queue = await this.ensureQueue();
    await queue.add('renew-provider', { providerType } satisfies RenewalJobData);
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }
    if (this.workspaceQueue) {
      await this.workspaceQueue.close();
      this.workspaceQueue = null;
    }
    this.workerInitialized = false;
  }
}

export const watchRenewalQueue = new WatchRenewalQueue();
