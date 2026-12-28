/**
 * Unified Watch Renewal Queue
 *
 * Renews ALL watch/subscription types, one workspace and provider per job:
 * - Gmail watches (via Pub/Sub)
 * - Google Calendar webhook watches
 * - Microsoft Calendar webhook subscriptions
 *
 * Replaces: gmailWatchRenewalQueue.ts + calendarRenewalQueue.ts
 */

import Bull from 'bull';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { renewExpiringWatchesInWorkspace } from '@/bypassAcl/appCoreServices';

const TAG = '[WatchRenewalQueue]';

function renewalTag(providerType: string): string {
  if (providerType === 'google-calendar') return '[CALENDAR_SYNC][GOOGLE][WATCH_RENEWAL]';
  if (providerType === 'microsoft-calendar') {
    return '[CALENDAR_SYNC][MICROSOFT][WATCH_RENEWAL]';
  }
  return TAG;
}

/** One workspace's renewal for one provider. */
export type WorkspaceRenewalJobData = { providerType: string; workspaceId: string };

/** One workspace's renewal: finding its expiring watches, renewing them, deactivating failures. */
export const WATCH_RENEWAL_WORKSPACE_QUEUE_NAME = 'watch-renewal-workspace';
const WORKSPACE_RENEWAL_JOB = 'renew-workspace';

// How far ahead of expiry each provider's watches are renewed
const RENEWAL_WITHIN_MS: Record<string, number> = {
  gmail: 24 * 60 * 60 * 1000, // Renew daily (idempotent)
  'google-calendar': 2 * 24 * 60 * 60 * 1000, // Renew within 2 days
  'microsoft-calendar': 2 * 24 * 60 * 60 * 1000, // Renew within 2 days
};

class WatchRenewalQueue {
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

  /** One workspace's renewal for `providerType`, in that workspace's scope. */
  private async runWorkspaceRenewal({ providerType, workspaceId }: WorkspaceRenewalJobData): Promise<{
    renewed: number;
    failed: number;
    deactivated: number;
  }> {
    const withinMs = RENEWAL_WITHIN_MS[providerType];
    if (withinMs === undefined) {
      logger.warn(`${renewalTag(providerType)} No renewal config for provider`, { providerType });
      return { renewed: 0, failed: 0, deactivated: 0 };
    }
    return renewExpiringWatchesInWorkspace(providerType, withinMs, workspaceId);
  }

  async initialize(): Promise<void> {
    if (this.workerInitialized) return;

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

    workspaceQueue.on('error', (err) => {
      logger.error(`${TAG} Queue error`, err);
    });

    this.workerInitialized = true;
    logger.info(`${TAG} Queue initialized`);
  }

  async close(): Promise<void> {
    if (this.workspaceQueue) {
      await this.workspaceQueue.close();
      this.workspaceQueue = null;
    }
    this.workerInitialized = false;
  }
}

export const watchRenewalQueue = new WatchRenewalQueue();
