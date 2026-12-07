import { registerShutdownQueue } from '@/utils/shutdownQueues';
import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';

// Job Types
export type EtaDeadlineJobType = 'check-eta-deadlines';

export interface EtaDeadlineJobData {
  type: EtaDeadlineJobType;
}

// Cron pattern: '0 0 * * *' = midnight every day (IST)
const MIDNIGHT_CRON = '0 0 * * *';

class EtaDeadlineQueue {
  private queue: Bull.Queue<EtaDeadlineJobData> | null = null;
  private isInitialized = false;
  private isInitializing = false;

  async initialize(): Promise<void> {
    if (this.isInitialized || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      this.queue = registerShutdownQueue(new Bull<EtaDeadlineJobData>('eta-deadline-check', {
        redis: {
          ...redisService.getRedisConfig(),
          lazyConnect: false,
        },
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
      }));

      this.setupEventListeners();

      // Schedule the repeatable job to run at midnight every day
      await this.scheduleRepeatableJob();

      this.isInitialized = true;
      logger.info('[ETA-DEADLINE] Queue initialized successfully');
    } catch (error) {
      logger.error('[ETA-DEADLINE] Failed to initialize queue:', error);
      this.isInitialized = false;
    } finally {
      this.isInitializing = false;
    }
  }

  private async scheduleRepeatableJob(): Promise<void> {
    if (!this.queue) return;

    await this.queue.add(
      'check-eta-deadlines',
      { type: 'check-eta-deadlines' },
      {
        repeat: {
          cron: MIDNIGHT_CRON,
          tz: 'Asia/Kolkata',
        },
        jobId: 'eta-deadline-check-repeatable',
      }
    );
    logger.info('[ETA-DEADLINE] Scheduled repeatable job: check-eta-deadlines (midnight daily)');
  }

  private setupEventListeners(): void {
    if (!this.queue) return;

    this.queue.on('failed', (job, error) => {
      logger.error(`[ETA-DEADLINE] Job ${job.name} failed:`, error);
    });

    this.queue.on('error', (error) => {
      logger.error('[ETA-DEADLINE] Queue error:', error);
    });

    this.queue.on('stalled', (job) => {
      logger.warn(`[ETA-DEADLINE] Job ${job.name} stalled`);
    });
  }

  getQueue(): Bull.Queue<EtaDeadlineJobData> {
    if (!this.queue) {
      throw new Error(
        '[ETA-DEADLINE] Queue not initialized — call initialize() first',
      );
    }
    return this.queue;
  }

  get isReady(): boolean {
    return this.isInitialized && this.queue !== null;
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.isInitialized = false;
      logger.info('[ETA-DEADLINE] Queue closed');
    }
  }
}

// Export singleton instance
export const etaDeadlineQueue = new EtaDeadlineQueue();
