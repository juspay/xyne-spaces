import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { addJobInWorkspace, type FanOutJob } from '@/bypassAcl/jobFanOutServices';

export interface AssignmentDrainJobData {
  userGroupId: string;
  workspaceId: string;
  why: string;
}

interface AssignmentDrainSweepJobData {
  why: string;
}

/** Per-group drains. */
export const ASSIGNMENT_DRAIN_QUEUE_NAME = 'assignment-drain';
/**
 * The safety net: a repeatable sweep over every workspace's queued groups. Its own queue, as it
 * belongs to no group: it only queues a drain per group, each from the group's workspace.
 */
export const ASSIGNMENT_DRAIN_SWEEP_QUEUE_NAME = 'assignment-drain-sweep';

const TAG = '[ASSIGNMENT-DRAIN]';
const DRAIN_JOB = 'drain-group';
const SAFETY_NET_JOB = 'drain-queued-groups';
const SAFETY_NET_JOB_ID = 'assignment-drain-safety-net';
const SAFETY_NET_EVERY_MS = 60_000;
const SAFETY_NET_RETRY_MS = 10_000;
const BUCKET_MS = 300;
const ENQUEUE_TIMEOUT_MS = 5_000;
const DRAIN_CONCURRENCY = 4;
const REBUILD_CHECK_EVERY_MS = 60_000;

class AssignmentDrainQueue {
  private queue: Bull.Queue<AssignmentDrainJobData> | null = null;
  private sweepQueue: Bull.Queue<AssignmentDrainSweepJobData> | null = null;
  private isProcessing = false;
  private safetyNetRetryTimer: NodeJS.Timeout | undefined;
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

  private ensureSweepQueue(): Bull.Queue<AssignmentDrainSweepJobData> {
    if (this.sweepQueue) return this.sweepQueue;
    this.sweepQueue = new Bull<AssignmentDrainSweepJobData>(ASSIGNMENT_DRAIN_SWEEP_QUEUE_NAME, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
    });
    this.sweepQueue.on('error', (error) => {
      logger.error(`${TAG} Sweep queue error:`, error);
    });
    return this.sweepQueue;
  }

  /** The drain job for a group: one per group per bucket, run when the bucket ends. */
  private drainJob(userGroupId: string, workspaceId: string, why: string): FanOutJob {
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
        this.ensureQueue().add(job.name as string, job.data as AssignmentDrainJobData, job.opts),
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
      const sweepQueue = this.ensureSweepQueue();

      queue.process(DRAIN_JOB, DRAIN_CONCURRENCY, async (job) => {
        const { userGroupId, workspaceId, why } = job.data;
        if (!userGroupId || !workspaceId) return;
        const { drainGroup } = await import('@/services/assignmentDrainService');
        const result = await drainGroup(userGroupId, workspaceId);
        logger.info(
          `${TAG} Drained group ${userGroupId} (${why}): assigned ${result.claimed.length}, ${result.remaining} waiting`,
        );
      });

      sweepQueue.process(SAFETY_NET_JOB, 1, async () => {
        const { listQueuedGroups, retryFailedAutoAssignEnqueues } = await import('@/services/assignmentDrainService');
        await retryFailedAutoAssignEnqueues();
        const groups = await listQueuedGroups();
        for (const { groupId, workspaceId } of groups) {
          // Queued from the group's workspace; the drain job does the work. A failed add is left to the next sweep.
          await addJobInWorkspace(queue, 'assignment-drain', workspaceId, 'auto-assign safety net', this.drainJob(groupId, workspaceId, 'safety-net')).catch(
            (error) => logger.warn(`${TAG} Could not queue the safety-net drain of group ${groupId}:`, error),
          );
        }
      });
      sweepQueue.on('failed', (job, error) => {
        logger.error(`${TAG} Sweep job ${job?.id} failed:`, error);
      });

      queue.on('failed', (job, error) => {
        logger.error(`${TAG} Job ${job?.id} failed:`, error);
      });

      queue.on('stalled', (job) => {
        logger.warn(`${TAG} Job ${job?.id} stalled - will retry`);
      });

      await this.registerSafetyNet(queue, sweepQueue);
      void this.rebuildIfLost(queue, sweepQueue);
      this.rebuildTimer = setInterval(() => void this.rebuildIfLost(queue, sweepQueue), REBUILD_CHECK_EVERY_MS);
      this.rebuildTimer.unref();
    } catch (error) {
      logger.error(`${TAG} Failed to initialize queue:`, error);
      this.isProcessing = false;
    }
  }

  private async rebuildIfLost(
    queue: Bull.Queue<AssignmentDrainJobData>,
    sweepQueue: Bull.Queue<AssignmentDrainSweepJobData>,
  ): Promise<void> {
    try {
      const { rebuildAutoAssignQueues } = await import('@/services/assignmentDrainService');
      if (await rebuildAutoAssignQueues()) await this.registerSafetyNet(queue, sweepQueue);
    } catch (error) {
      logger.error(`${TAG} Rebuilding the auto-assign queues failed:`, error);
    }
  }

  private async registerSafetyNet(
    queue: Bull.Queue<AssignmentDrainJobData>,
    sweepQueue: Bull.Queue<AssignmentDrainSweepJobData>,
  ): Promise<void> {
    this.safetyNetRetryTimer = undefined;
    try {
      // Also clears the safety net from the drain queue, where it ran before it had its own.
      for (const q of [queue, sweepQueue] as Bull.Queue[]) {
        for (const job of await q.getRepeatableJobs()) {
          await q.removeRepeatableByKey(job.key);
        }
      }
      await sweepQueue.add(
        SAFETY_NET_JOB,
        { why: 'safety-net' },
        { repeat: { every: SAFETY_NET_EVERY_MS }, jobId: SAFETY_NET_JOB_ID },
      );

      logger.info(`✓ ${TAG} Queue initialized (processing, safety net every ${SAFETY_NET_EVERY_MS / 1000}s)`);
    } catch (error) {
      if (this.queue !== queue) return;
      logger.error(`${TAG} Failed to register the safety net; retrying in ${SAFETY_NET_RETRY_MS / 1000}s:`, error);
      this.safetyNetRetryTimer = setTimeout(() => void this.registerSafetyNet(queue, sweepQueue), SAFETY_NET_RETRY_MS);
    }
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      await this.sweepQueue?.close();
      this.sweepQueue = null;
      clearTimeout(this.safetyNetRetryTimer);
      this.safetyNetRetryTimer = undefined;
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
