import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';

interface AssignmentDrainJobData {
  userGroupId?: string;
  workspaceId?: string;
  why: string;
}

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
const CONSUMER_CHECK_EVERY_MS = 60_000;
const LOCAL_DRAIN_BUDGET_MS = 5_000;

class AssignmentDrainQueue {
  private queue: Bull.Queue<AssignmentDrainJobData> | null = null;
  private isProcessing = false;
  private safetyNetRetryTimer: NodeJS.Timeout | undefined;
  private rebuildTimer: NodeJS.Timeout | undefined;
  private consumerCheckTimer: NodeJS.Timeout | undefined;
  private localDrain: Promise<void> | undefined;

  private ensureQueue(): Bull.Queue<AssignmentDrainJobData> {
    if (this.queue) return this.queue;

    this.queue = new Bull<AssignmentDrainJobData>('assignment-drain', {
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

  async enqueue(userGroupId: string, workspaceId: string, why: string): Promise<void> {
    const now = Date.now();
    const bucket = Math.floor(now / BUCKET_MS);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.ensureQueue().add(
          DRAIN_JOB,
          { userGroupId, workspaceId, why },
          { jobId: `drain:${userGroupId}:${bucket}`, delay: (bucket + 1) * BUCKET_MS - now },
        ),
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

      queue.process(SAFETY_NET_JOB, 1, async () => {
        const { listQueuedGroups, retryFailedAutoAssignEnqueues } = await import('@/services/assignmentDrainService');
        await retryFailedAutoAssignEnqueues();
        const groups = await listQueuedGroups();
        for (const { groupId, workspaceId } of groups) {
          requestGroupDrain(groupId, workspaceId, 'safety-net');
        }
      });

      queue.on('failed', (job, error) => {
        logger.error(`${TAG} Job ${job?.id} failed:`, error);
      });

      queue.on('stalled', (job) => {
        logger.warn(`${TAG} Job ${job?.id} stalled - will retry`);
      });

      await this.registerSafetyNet(queue);
      void this.rebuildIfLost(queue);
      this.rebuildTimer = setInterval(() => {
        void this.rebuildIfLost(queue);
        this.localDrain ??= this.drainQueuedGroupsLocally().finally(() => {
          this.localDrain = undefined;
        });
      }, REBUILD_CHECK_EVERY_MS);
      this.rebuildTimer.unref();
    } catch (error) {
      logger.error(`${TAG} Failed to initialize queue:`, error);
      this.isProcessing = false;
    }
  }

  watchForConsumer(): void {
    if (this.consumerCheckTimer) return;
    const queue = this.ensureQueue();
    this.consumerCheckTimer = setInterval(async () => {
      try {
        if ((await queue.getWorkers()).length > 0) return;
        logger.error(`${TAG} Nothing is processing the assignment queue; set ENABLE_ASSIGNMENT_DRAIN_WORKER on the worker too`);
      } catch (error) {
        logger.warn(`${TAG} Could not check whether anything is processing the assignment queue:`, error);
      }
    }, CONSUMER_CHECK_EVERY_MS);
    this.consumerCheckTimer.unref();
  }

  private async drainQueuedGroupsLocally(): Promise<void> {
    try {
      const { drainGroup, listQueuedGroups } = await import('@/services/assignmentDrainService');
      for (const { groupId, workspaceId } of await listQueuedGroups()) {
        if (!this.isProcessing) return;
        await drainGroup(groupId, workspaceId, { budgetMs: LOCAL_DRAIN_BUDGET_MS }).catch((error) =>
          logger.error(`${TAG} Local drain of group ${groupId} failed:`, error),
        );
      }
    } catch (error) {
      logger.error(`${TAG} Local drain failed:`, error);
    }
  }

  private async rebuildIfLost(queue: Bull.Queue<AssignmentDrainJobData>): Promise<void> {
    try {
      const { rebuildAutoAssignQueues } = await import('@/services/assignmentDrainService');
      if (await rebuildAutoAssignQueues()) await this.registerSafetyNet(queue);
    } catch (error) {
      logger.error(`${TAG} Rebuilding the auto-assign queues failed:`, error);
    }
  }

  private async registerSafetyNet(queue: Bull.Queue<AssignmentDrainJobData>): Promise<void> {
    this.safetyNetRetryTimer = undefined;
    try {
      const repeatableJobs = await queue.getRepeatableJobs();
      for (const job of repeatableJobs) {
        await queue.removeRepeatableByKey(job.key);
      }
      await queue.add(
        SAFETY_NET_JOB,
        { why: 'safety-net' },
        { repeat: { every: SAFETY_NET_EVERY_MS }, jobId: SAFETY_NET_JOB_ID },
      );

      logger.info(`✓ ${TAG} Queue initialized (processing, safety net every ${SAFETY_NET_EVERY_MS / 1000}s)`);
    } catch (error) {
      if (this.queue !== queue) return;
      logger.error(`${TAG} Failed to register the safety net; retrying in ${SAFETY_NET_RETRY_MS / 1000}s:`, error);
      this.safetyNetRetryTimer = setTimeout(() => void this.registerSafetyNet(queue), SAFETY_NET_RETRY_MS);
    }
  }

  async close(): Promise<void> {
    if (this.queue) {
      this.isProcessing = false;
      clearInterval(this.consumerCheckTimer);
      this.consumerCheckTimer = undefined;
      await Promise.all([this.queue.close(), this.localDrain]);
      clearTimeout(this.safetyNetRetryTimer);
      this.safetyNetRetryTimer = undefined;
      clearInterval(this.rebuildTimer);
      this.rebuildTimer = undefined;
      this.queue = null;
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
