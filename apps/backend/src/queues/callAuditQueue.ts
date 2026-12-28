import Bull from 'bull';
import { continueAfterCallAuditJob, giveUpCallAuditJob, runCallAuditJob, unfinishedCallAuditIds } from '@/bypassAcl/callAuditServices';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

export interface CallAuditJobData {
  /** call_audits.id: everything else is read from the row. */
  auditId: string;
}

const CHECK_QUEUE = 'call-audit';
const CONTINUE_QUEUE = 'call-audit-continue';
const TAG = '[CALL-AUDIT]';
const IN_PROGRESS = ['waiting', 'active', 'delayed', 'paused'];

/** Calls checked at once by one worker. What a model takes at once is up to the method. */
const CONCURRENCY = 2;

/**
 * Checks calls for the "Audit calls" and "Audit call" workflow steps, which wait meanwhile without
 * holding a workflow worker. A step has one audit for each of its calls, and each audit a job in two
 * queues:
 *
 * - `call-audit` runs the audit's method and saves the result. It is tried three times.
 * - `call-audit-continue` lets the waiting run go on when no other audit of the step is left, also
 *   after a failed audit. It is apart, so a problem there never repeats a check, and a run whose calls
 *   are done doesn't wait for the calls of others.
 *
 * Both read the audit first and do nothing when their work is done, so running a job twice is safe.
 * The API only adds jobs; the consumer runs with the workflows worker (worker.ts).
 */
class CallAuditQueue {
  private readonly queues = new Map<string, Bull.Queue<CallAuditJobData>>();
  private consuming = false;

  private queue(name: string): Bull.Queue<CallAuditJobData> {
    const existing = this.queues.get(name);
    if (existing) return existing;
    const queue = new Bull<CallAuditJobData>(name, {
      redis: { ...redisService.getRedisConfig(), lazyConnect: false },
      defaultJobOptions: { removeOnComplete: true, removeOnFail: 1000 },
      // A deploy can interrupt the same check more than once. Bull's default of 1 would fail it.
      settings: { maxStalledCount: 3 },
    });
    queue.on('error', (error) => {
      logger.error(`${TAG} Queue error in ${name}:`, error);
    });
    this.queues.set(name, queue);
    return queue;
  }

  /** Adds the audit's job, unless one is already waiting or running. */
  private async add(name: string, auditId: string, options: Bull.JobOptions): Promise<void> {
    const queue = this.queue(name);
    const existing = await queue.getJob(auditId);
    if (existing) {
      if (IN_PROGRESS.includes(await existing.getState())) return;
      // Bull refuses an id that a failed job still has.
      await existing.remove();
    }
    await queue.add({ auditId }, { ...options, jobId: auditId });
  }

  /**
   * One job for each audit of a step. The first call of every run goes before the second call of any, so
   * a run of a few calls doesn't wait for a run of many.
   */
  async enqueue(auditIds: readonly string[]): Promise<void> {
    for (const [index, auditId] of auditIds.entries()) {
      await this.add(CHECK_QUEUE, auditId, { priority: index + 1, attempts: 3, backoff: { type: 'exponential', delay: 15_000 } });
    }
  }

  private async enqueueContinue(auditId: string): Promise<void> {
    // The run may still be saving that it waits, so the first tries can come too early.
    await this.add(CONTINUE_QUEUE, auditId, { attempts: 10, backoff: { type: 'exponential', delay: 1_000 } });
  }

  /** Starts working on the jobs (once, from worker.ts), and picks up audits whose job was lost. */
  async startConsumer(): Promise<void> {
    if (this.consuming) return;
    this.consuming = true;
    const checks = this.queue(CHECK_QUEUE);
    const continues = this.queue(CONTINUE_QUEUE);

    void checks.process(CONCURRENCY, async ({ data: { auditId } }) => {
      if (await runCallAuditJob(auditId)) await this.enqueueContinue(auditId);
    });
    void continues.process(({ data: { auditId } }) => continueAfterCallAuditJob(auditId));
    checks.on('failed', (job, error) => {
      logger.error(`${TAG} The check of audit ${job.data.auditId} failed (attempt ${job.attemptsMade}):`, error);
      void this.giveUpWhenFailed(job);
    });
    continues.on('failed', (job, error) => {
      logger.error(`${TAG} The run of audit ${job.data.auditId} did not go on (attempt ${job.attemptsMade}):`, error);
    });

    await this.enqueue(await unfinishedCallAuditIds());
    logger.info(`${TAG} Consumer started (concurrency=${CONCURRENCY})`);
  }

  /** After the last try: the audit is marked failed and the run goes on. */
  private async giveUpWhenFailed(job: Bull.Job<CallAuditJobData>): Promise<void> {
    const { auditId } = job.data;
    try {
      // A job with tries left is `delayed`. One that stalled too often is failed without its tries being used up.
      if (!(await job.isFailed())) return;
      await giveUpCallAuditJob(auditId);
      await this.enqueueContinue(auditId);
    } catch (error) {
      logger.error(`${TAG} Could not record that audit ${auditId} failed:`, error);
    }
  }

  async close(): Promise<void> {
    // Doesn't wait for running checks: they stall and another worker picks them up.
    await Promise.all([...this.queues.values()].map((queue) => queue.close(true)));
    this.queues.clear();
    this.consuming = false;
    logger.info(`${TAG} Queues closed`);
  }
}

export const callAuditQueue = new CallAuditQueue();
