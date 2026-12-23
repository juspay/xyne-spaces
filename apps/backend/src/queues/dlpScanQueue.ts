import Bull from 'bull';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { dlpConfigured, dlpModeOf } from '@/services/dlp/dlpConfig';
import { DLP_PRIORITY, type DlpScanJob, type DlpScanReason, type EntityRef } from '@/services/dlp/types';

export const DLP_SCAN_QUEUE = 'dlp-scan';
export const DLP_SCAN_JOB = 'scan';
export const DLP_SWEEP_JOB = 'sweep';
/** One page of a backfill run (services/dlp/backfill.ts). */
export const DLP_BACKFILL_JOB = 'backfill';
const SWEEP_JOB_ID = 'dlp-sweep';
const SWEEP_EVERY_MS = 5 * 60 * 1000;
const LIVE_DELAY_MS = 1000;
/** Bull job states in which the job will still run. */
const QUEUED_STATES = new Set(['waiting', 'delayed', 'paused']);

/** A backfill step names its run; everything else about the run is in its Redis record. */
export interface DlpBackfillStepJob {
  workspaceId: string;
  runId: string;
}

export type DlpQueueJob = DlpScanJob | DlpBackfillStepJob | Record<string, never>;

const priorityOf = (reason: DlpScanReason): number =>
  reason === 'create' || reason === 'update' ? DLP_PRIORITY.live : reason === 'sweep' ? DLP_PRIORITY.sweep : DLP_PRIORITY.backfill;

/**
 * The `dlp-scan` queue: one job per scanned column of a row, carrying ids only (the worker reads
 * the row, so the job never holds text and is never stale). Live writes run first, then the
 * sweeper, then backfill.
 */
class DlpScanQueue {
  private queue: Bull.Queue<DlpQueueJob> | null = null;
  private isInitialized = false;
  private isInitializing = false;

  async initialize(): Promise<void> {
    if (this.isInitialized || this.isInitializing) {
      return;
    }
    this.isInitializing = true;
    try {
      this.queue = new Bull<DlpQueueJob>(DLP_SCAN_QUEUE, {
        redis: { ...redisService.getRedisConfig(), lazyConnect: false },
        defaultJobOptions: {
          attempts: 6,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
        settings: { lockDuration: 2 * 60 * 1000, stalledInterval: 60 * 1000, maxStalledCount: 2 },
      });
      this.queue.on('error', err => logger.error('[DLP-SCAN-QUEUE] Queue error:', err));
      this.isInitialized = true;
      logger.info('[DLP-SCAN-QUEUE] Initialized');
    } catch (error) {
      logger.error('[DLP-SCAN-QUEUE] Failed to initialize:', error);
      this.isInitialized = false;
    } finally {
      this.isInitializing = false;
    }
  }

  get isReady(): boolean {
    return this.isInitialized && this.queue !== null;
  }

  getQueue(): Bull.Queue<DlpQueueJob> {
    if (!this.queue) {
      throw new Error('[DLP-SCAN-QUEUE] Queue not initialized — call initialize() first');
    }
    return this.queue;
  }

  /**
   * Asks for one column of one row to be scanned. Returns at once when DLP is not configured or
   * the workspace's mode is off, and never throws into the caller: a save must not fail or wait
   * because of DLP. A row that is missed here is picked up by the sweeper.
   */
  async enqueue(ref: EntityRef, reason: DlpScanReason): Promise<void> {
    try {
      if (!dlpConfigured() || !ref.workspaceId || !ref.entityId || !this.queue) {
        return;
      }
      if ((await dlpModeOf(ref.workspaceId)) === 'off') {
        return;
      }
      await this.add(ref, reason);
    } catch (error) {
      logger.warn('[DLP-SCAN-QUEUE] enqueue failed; the sweeper will pick the row up', {
        entityType: ref.entityType,
        entityId: ref.entityId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }

  /** Several columns of the same or different rows; same guarantees as enqueue. */
  async enqueueMany(refs: EntityRef[], reason: DlpScanReason): Promise<void> {
    await Promise.all(refs.map(ref => this.enqueue(ref, reason)));
  }

  /** The add itself, without the mode check: the sweeper and the backfill have already made it. */
  async add(ref: EntityRef, reason: DlpScanReason): Promise<void> {
    const queue = this.getQueue();
    const data: DlpScanJob = { entityType: ref.entityType, entityId: ref.entityId, workspaceId: ref.workspaceId, reason, enqueuedAt: Date.now() };
    const opts = { priority: priorityOf(reason) };
    // One job per entity: Bull ignores an add while a job with the same id exists.
    let jobId = `${ref.entityType}:${ref.entityId}`;
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'active') {
        // The running scan may have read the row before this write: run once more after it.
        jobId = `${jobId}:again`;
        const again = await queue.getJob(jobId);
        if (again) {
          if (QUEUED_STATES.has(await again.getState())) {
            return;
          }
          await again.remove().catch(() => undefined);
        }
      } else if (QUEUED_STATES.has(state)) {
        return; // it will read the row as it is when it runs
      } else {
        // failed, completed, or a job record left in no list ("stuck"): any of these would
        // block every later add for this entity.
        await existing.remove().catch(() => undefined);
      }
    }
    // Live jobs are added inside the writer's transaction: wait for it to commit.
    const delay = jobId.endsWith(':again') ? 2000 : opts.priority === DLP_PRIORITY.live ? LIVE_DELAY_MS : 0;
    await queue.add(DLP_SCAN_JOB, data, { ...opts, jobId, ...(delay > 0 && { delay }) });
  }

  /** The sweeper: a repeatable job every 5 minutes, one instance at a time through a fixed id. */
  async scheduleSweep(): Promise<void> {
    const queue = this.getQueue();
    for (const job of await queue.getRepeatableJobs()) {
      if (job.name === DLP_SWEEP_JOB && job.every !== SWEEP_EVERY_MS) {
        await queue.removeRepeatableByKey(job.key);
      }
    }
    await queue.add(DLP_SWEEP_JOB, {}, { repeat: { every: SWEEP_EVERY_MS }, jobId: SWEEP_JOB_ID, attempts: 1, removeOnComplete: true, removeOnFail: true });
  }

  /**
   * The next page of a backfill run, after `delayMs`. One step at a time per run: the step that
   * is running adds the next one. Lowest priority, so live scans and the sweeper go first.
   */
  async addBackfillStep(job: DlpBackfillStepJob, delayMs = 0): Promise<void> {
    await this.getQueue().add(DLP_BACKFILL_JOB, job, {
      priority: DLP_PRIORITY.backfill,
      attempts: 6,
      removeOnComplete: true,
      removeOnFail: true,
      ...(delayMs > 0 && { delay: delayMs }),
    });
  }

  /** Jobs waiting to run; a backfill pauses above a threshold. */
  async waitingCount(): Promise<number> {
    return this.getQueue().getWaitingCount();
  }

  async close(): Promise<void> {
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
      this.isInitialized = false;
      logger.info('[DLP-SCAN-QUEUE] Closed');
    }
  }
}

export const dlpScanQueue = new DlpScanQueue();
