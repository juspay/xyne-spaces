import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';

export interface AssignmentDrainJobData {
  userGroupId: string;
  workspaceId: string;
  why: string;
}

/** Per-group drains. */
export const ASSIGNMENT_DRAIN_QUEUE_NAME = 'assignment-drain';

const TAG = '[ASSIGNMENT-DRAIN]';
const DRAIN_JOB = 'drain-group';
const BUCKET_MS = 300;
const ENQUEUE_TIMEOUT_MS = 5_000;
const DRAIN_CONCURRENCY = 4;
const REBUILD_CHECK_EVERY_MS = 60_000;

class AssignmentDrainQueue {
  private queue: Bull.Queue<AssignmentDrainJobData> | null = null;
  private isProcessing = false;
  private rebuildTimer: NodeJS.Timeout | undefined;

  private ensureQueue(): Bull.Queue<AssignmentDrainJobData> {
    if (this.queue) return this.queue;

    this.queue = new Bull<AssignmentDrainJobData>(ASSIGNMENT_DRAIN_QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    this.queue.on('error', (error) => {
      logger.error(`${TAG} Queue error:`, error);
    });
    return this.queue;
  }

  /** The drain job for a group: one per group per bucket, run when the bucket ends. */
  private drainJob(userGroupId: string, workspaceId: string, why: string): { name: string; data: AssignmentDrainJobData; opts: Bull.JobOptions } {
    const now = Date.now();
    const bucket = Math.floor(now / BUCKET_MS);
    const data: AssignmentDrainJobData = { userGroupId, workspaceId, why };
    return { name: DRAIN_JOB, data, opts: { jobId: `drain:${userGroupId}:${bucket}`, delay: (bucket + 1) * BUCKET_MS - now } };
  }

  async enqueue(userGroupId: string, workspaceId: string, why: string): Promise<void> {
    const job = this.drainJob(userGroupId, workspaceId, why);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.ensureQueue().add(job.name, job.data, job.opts),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`enqueue timed out after ${ENQUEUE_TIMEOUT_MS}ms`)), ENQUEUE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      const queue = this.ensureQueue();

      queue.process(DRAIN_JOB, DRAIN_CONCURRENCY, async (job) => {
        const { userGroupId, workspaceId, why } = job.data;
        if (!userGroupId || !workspaceId) return;
        const { drainGroup } = await import('@/services/assignmentDrainService');
        const result = await drainGroup(userGroupId, workspaceId);
        logger.info(
          `${TAG} Drained group ${userGroupId} (${why}): assigned ${result.claimed.length}, ${result.remaining} waiting`,
        );
      });

      queue.on('failed', (job, error) => {
        logger.error(`${TAG} Job ${job?.id} failed:`, error);
      });

      queue.on('stalled', (job) => {
        logger.warn(`${TAG} Job ${job?.id} stalled - will retry`);
      });

      void this.rebuildIfLost();
      this.rebuildTimer = setInterval(() => void this.rebuildIfLost(), REBUILD_CHECK_EVERY_MS);
      this.rebuildTimer.unref();
      logger.info(`✓ ${TAG} Queue initialized (processing)`);
    } catch (error) {
      logger.error(`${TAG} Failed to initialize queue:`, error);
      this.isProcessing = false;
    }
  }

  private async rebuildIfLost(): Promise<void> {
    try {
      const { rebuildAutoAssignQueues } = await import('@/services/assignmentDrainService');
      await rebuildAutoAssignQueues();
    } catch (error) {
      logger.error(`${TAG} Rebuilding the auto-assign queues failed:`, error);
    }
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      clearInterval(this.rebuildTimer);
      this.rebuildTimer = undefined;
      this.queue = null;
      this.isProcessing = false;
      logger.info(`🛑 ${TAG} Queue closed`);
    }
  }
}

export const assignmentDrainQueue = new AssignmentDrainQueue();

export function requestGroupDrain(userGroupId: string | null | undefined, workspaceId: string, why: string): void {
  if (!userGroupId) return;
  assignmentDrainQueue.enqueue(userGroupId, workspaceId, why).catch((error) => {
    logger.warn(`${TAG} Could not enqueue a drain for group ${userGroupId} (${why}); draining inline`, error);
    import('@/services/assignmentDrainService')
      .then(({ drainGroup }) => drainGroup(userGroupId, workspaceId))
      .then((result) =>
        logger.info(
          `${TAG} Inline drain of group ${userGroupId} (${why}): assigned ${result.claimed.length}, ${result.remaining} waiting`,
        ),
      )
      .catch((drainError) => logger.error(`${TAG} Inline drain of group ${userGroupId} failed (${why}):`, drainError));
  });
}
