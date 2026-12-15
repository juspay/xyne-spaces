import Bull from 'bull';
import { logger } from '@/utils/logger';
import { userStatusService } from '@/services/userStatusService';
import { config } from '@/config/env';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { db } from '@/database/client';

export interface PresenceCleanupJobData {
  type: 'mark-user-offline';
  userId?: string;
}


// Grace period before marking user offline after disconnect (default: 5 minutes)
const OFFLINE_GRACE_PERIOD_MS = config.presenceOfflineGracePeriodMs;

class PresenceCleanupQueue {
  private queue: Bull.Queue<PresenceCleanupJobData> | null = null;
  private isInitialized = false;
  private isInitializing = false;

  async initialize(): Promise<void> {
    if (this.isInitialized || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      const redisConfig = {
        host: config.redis.host,
        port: config.redis.port,
        maxRetriesPerRequest: 3,
        ...(config.redis.password && { password: config.redis.password }),
        ...(config.redis.tls && {
          tls: {
            rejectUnauthorized: false
          }
        })
      };

      this.queue = new Bull<PresenceCleanupJobData>('presence-cleanup', {
        redis: redisConfig,
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
        settings: {
          lockDuration: 30000,
          stalledInterval: 30000,
          maxStalledCount: 2,
        },
      });

      this.setupProcessor();
      this.setupEventListeners();

      // Remove any stale repeatable jobs from previous deployments
      await this.removeExistingRepeatableJobs();

      this.isInitialized = true;
      logger.info('✓ PresenceCleanupQueue initialized successfully');
    } catch (error) {
      logger.error('Failed to initialize presence cleanup queue:', error);
      this.isInitialized = false;
    } finally {
      this.isInitializing = false;
    }
  }

  private async removeExistingRepeatableJobs(): Promise<void> {
    if (!this.queue) return;

    try {
      const repeatableJobs = await this.queue.getRepeatableJobs();
      for (const job of repeatableJobs) {
        await this.queue.removeRepeatableByKey(job.key);
        logger.info(`[PRESENCE-CLEANUP] Removed stale repeatable job: ${job.key}`);
      }
    } catch (error) {
      logger.error('Error removing existing repeatable jobs:', error);
    }
  }

  private setupProcessor(): void {
    if (!this.queue) return;

    // Delayed job for graceful offline after disconnect
    this.queue.process('mark-user-offline', async (job) => {
      const { userId } = job.data;
      if (!userId) {
        logger.warn('[PRESENCE-CLEANUP] mark-user-offline job missing userId');
        return;
      }
      
      logger.info(`[PRESENCE-CLEANUP] Grace period expired, marking user ${userId} offline`);
      // Runs in the user's own workspace. A user that is gone is skipped.
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'user', { id: userId }).catch(() => null);
      if (!workspaceId) {
        logger.warn(`[PRESENCE-CLEANUP] User ${userId} not found, skipping`);
        return;
      }
      await asService(
        ['User', 'UserPresence'],
        'presence cleanup: mark one user offline after the grace period, in their workspace',
        'presence-cleanup-queue',
        workspaceId,
        async () => await userStatusService.markUserOffline(userId),
      );
    });
  }

  private setupEventListeners(): void {
    if (!this.queue) return;

    this.queue.on('failed', (job, error) => {
      logger.error(`[PRESENCE-CLEANUP] Job ${job.name} failed:`, error);
    });

    this.queue.on('error', (error) => {
      logger.error('[PRESENCE-CLEANUP] Queue error:', error);
    });
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.isInitialized = false;
      logger.info('[PRESENCE-CLEANUP] Queue closed');
    }
  }

  /**
   * Schedule a delayed job to mark user offline after grace period.
   * If user reconnects before grace period expires, cancel with cancelOfflineJob().
   */
  async scheduleOfflineJob(userId: string): Promise<void> {
    if (!this.queue) {
      logger.warn('[PRESENCE-CLEANUP] Queue not initialized, cannot schedule offline job');
      return;
    }

    const jobId = `mark-offline-${userId}`;
    
    // Remove any existing job for this user first
    const existingJob = await this.queue.getJob(jobId);
    if (existingJob) {
      await existingJob.remove();
    }

    await this.queue.add(
      'mark-user-offline',
      { type: 'mark-user-offline', userId },
      {
        delay: OFFLINE_GRACE_PERIOD_MS,
        jobId,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: true,
        removeOnFail: false,
      }
    );
    logger.info(`[PRESENCE-CLEANUP] Scheduled offline job for user ${userId} in ${OFFLINE_GRACE_PERIOD_MS / 1000}s`);
  }

  /**
   * Cancel a pending offline job if user reconnects within grace period.
   */
  async cancelOfflineJob(userId: string): Promise<boolean> {
    if (!this.queue) {
      return false;
    }

    const jobId = `mark-offline-${userId}`;
    const job = await this.queue.getJob(jobId);
    
    if (job) {
      await job.remove();
      logger.info(`[PRESENCE-CLEANUP] Cancelled offline job for user ${userId} (reconnected within grace period)`);
      return true;
    }
    
    return false;
  }
}

export const presenceCleanupQueue = new PresenceCleanupQueue();
