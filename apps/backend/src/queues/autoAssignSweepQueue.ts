import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { sweepUnassignedTicketsInDeskWorkspace } from '@/bypassAcl/queueServices';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';

export interface AutoAssignSweepJobData {
  channelId: string;
  workspaceId: string;
  // Who asked for the sweep. Logged only — the classification worker attributes every
  // write it makes to the automations bot, exactly as it does for a new ticket.
  requestedBy: string;
  // Ticket creation window to sweep, as ISO strings (Bull serialises job data to JSON, so
  // a Date would arrive back as a string anyway). Required: the caller picks the window,
  // so a press can never mean "the entire history of this desk" by accident.
  createdFrom: string;
  createdTo: string;
}

const JOB_NAME = 'auto-assign-sweep';

// Assignment runs once, at ticket creation. A ticket that arrives while no group member is
// available gets no assignee, and nothing retries it — `reassignTicketAwayFrom` only moves
// tickets AWAY from a user, so an unowned ticket stays unowned. This queue is that retry,
// run on request: a desk manager who can see their group is staffed again presses
// "Auto-assign now" in desk settings.
//
// A job only enqueues. Each ticket then goes through the same classification worker that
// assigns a newly created ticket, so the group write, the assignee write, activities,
// workload sync and websocket updates all have exactly one implementation.
class AutoAssignSweepQueue {
  private queue: Bull.Queue<AutoAssignSweepJobData> | null = null;
  private isInitialized = false;
  private isInitializing = false;

  async initialize(): Promise<void> {
    if (this.isInitialized || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      const redisConfig = { ...redisService.getRedisConfig(), lazyConnect: false };

      this.queue = new Bull<AutoAssignSweepJobData>('auto-assign-sweep', {
        redis: redisConfig,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: false,
          removeOnFail: false,
        },
      });

      this.setupProcessor();
      this.setupEventListeners();

      this.isInitialized = true;
      logger.info('[AUTO-ASSIGN-SWEEP] Queue initialized successfully');
    } catch (error) {
      logger.error('[AUTO-ASSIGN-SWEEP] Failed to initialize queue:', error);
      this.isInitialized = false;
    } finally {
      this.isInitializing = false;
    }
  }

  /**
   * Request a sweep of one desk.
   *
   * Keyed on the channel, not on the requested window: one sweep per desk at a time,
   * whatever window the second request asked for. A request arriving while the previous
   * sweep is still queued, running, or draining its classification jobs is refused rather
   * than started, and returns false so the caller can say the sweep was already running
   * instead of implying it began a fresh one.
   */
  async enqueue(data: AutoAssignSweepJobData): Promise<{ queued: boolean }> {
    if (!this.queue) {
      throw new Error('Auto-assign sweep queue not initialized');
    }

    const jobId = `sweep:channel:${data.channelId}`;
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'waiting' || state === 'active' || state === 'delayed') {
        logger.info(`[AUTO-ASSIGN-SWEEP] Sweep already pending for channel ${data.channelId}`);
        return { queued: false };
      }
      if (state === 'completed') {
        const { lastJobId } = (existing.returnvalue ?? {}) as { lastJobId?: string | null };
        if (lastJobId) {
          const pending = await emailClassificationQueue.getQueue().getJob(lastJobId);
          if (pending) {
            logger.info(
              `[AUTO-ASSIGN-SWEEP] Sweep for channel ${data.channelId} is still draining ` +
              `(${lastJobId} not run yet)`,
            );
            return { queued: false };
          }
        }
      }
      // Drained, or failed. Either way the id is still taken — neither removeOnComplete
      // nor removeOnFail clears it — so drop it here, or every later request for this desk
      // would answer "already pending" and no sweep would ever run again.
      await existing.remove();
    }

    await this.queue.add(JOB_NAME, data, { jobId });
    logger.info(
      `[AUTO-ASSIGN-SWEEP] Queued sweep for channel ${data.channelId} ` +
      `(requestedBy=${data.requestedBy} window=${data.createdFrom}..${data.createdTo})`,
    );
    return { queued: true };
  }

  private setupProcessor(): void {
    if (!this.queue) return;

    this.queue.process(JOB_NAME, async job => {
      const { channelId, createdFrom, createdTo } = job.data;
      logger.info(
        `[AUTO-ASSIGN-SWEEP] Processing job ${job.id} — channel ${channelId} window ${createdFrom}..${createdTo}`,
      );
      // The desk's own workspace, as the user who asked for the sweep.
      const result = await sweepUnassignedTicketsInDeskWorkspace(job.data);
      logger.info(
        `[AUTO-ASSIGN-SWEEP] Job ${job.id} completed — channel ${channelId} ` +
        `enqueued=${result.enqueued} skippedNoEmail=${result.skippedNoEmail} skippedNoGroup=${result.skippedNoGroup}`,
      );
      return result;
    });
  }

  private setupEventListeners(): void {
    if (!this.queue) return;

    this.queue.on('failed', (job, error) => {
      logger.error(`[AUTO-ASSIGN-SWEEP] Job ${job?.id} failed:`, error);
    });
    this.queue.on('error', error => {
      logger.error('[AUTO-ASSIGN-SWEEP] Queue error:', error);
    });
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.isInitialized = false;
      logger.info('[AUTO-ASSIGN-SWEEP] Queue closed');
    }
  }
}

export const autoAssignSweepQueue = new AutoAssignSweepQueue();
