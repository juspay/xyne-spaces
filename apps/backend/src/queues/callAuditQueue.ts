import Bull from 'bull';
import { getUserIdentityData, identityRequest } from '@/bypassAcl/userServices';
import { runInRequestContext } from '@/database/tenant/context';
import { failCallAudit, runCallAudit } from '@/services/callAudit/callAuditService';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

/** Whose access a job has: an owner of the workflow that asked for the audits. */
export interface AuditsRunAs {
  workspaceId: string;
  userId: string;
}

interface CallAuditJobData extends AuditsRunAs {
  /** call_audits.id: everything else is read from the row. */
  auditId: string;
  /** Set once the check failed for the last time, for the job that lets the run go on. */
  gaveUp?: boolean;
}

const CHECK_QUEUE = 'call-audit';
const CONTINUE_QUEUE = 'call-audit-continue';
const TAG = '[CALL-AUDIT]';
const IN_PROGRESS = ['waiting', 'active', 'delayed', 'paused'];

/** Calls checked at once by one worker. What a model takes at once is up to the method. */
const CONCURRENCY = 2;

/** Runs `fn` with the person's access, as one of their own requests would. */
async function asPerson<T>({ workspaceId, userId }: AuditsRunAs, fn: () => Promise<T>): Promise<T> {
  const identity = await getUserIdentityData(userId, workspaceId);
  if (!identity) throw new Error(`${TAG} The workflow's owner ${userId} can no longer act in the workspace`);
  return runInRequestContext(identityRequest(identity), fn);
}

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
 * Both run as a person, under the same access checks as that person's own requests.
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
  private async add(name: string, data: CallAuditJobData, options: Bull.JobOptions): Promise<void> {
    const { auditId } = data;
    const queue = this.queue(name);
    const existing = await queue.getJob(auditId);
    if (existing) {
      if (IN_PROGRESS.includes(await existing.getState())) return;
      // Bull refuses an id that a failed job still has.
      await existing.remove();
    }
    await queue.add(data, { ...options, jobId: auditId });
  }

  /**
   * One job for each audit of a step. The first call of every run goes before the second call of any, so
   * a run of a few calls doesn't wait for a run of many.
   */
  async enqueue(auditIds: readonly string[], runAs: AuditsRunAs): Promise<void> {
    for (const [index, auditId] of auditIds.entries()) {
      await this.add(CHECK_QUEUE, { auditId, ...runAs }, { priority: index + 1, attempts: 3, backoff: { type: 'exponential', delay: 15_000 } });
    }
  }

  private async enqueueContinue(data: CallAuditJobData): Promise<void> {
    // The run may still be saving that it waits, so the first tries can come too early.
    await this.add(CONTINUE_QUEUE, data, { attempts: 10, backoff: { type: 'exponential', delay: 1_000 } });
  }

  /** Starts working on the jobs (once, from worker.ts). */
  startConsumer(): void {
    if (this.consuming) return;
    this.consuming = true;
    const checks = this.queue(CHECK_QUEUE);
    const continues = this.queue(CONTINUE_QUEUE);

    void checks.process(CONCURRENCY, async ({ data }) => {
      await asPerson(data, () => runCallAudit(data.auditId));
      await this.enqueueContinue(data);
    });
    void continues.process(async ({ data }) => {
      const { auditId, gaveUp } = data;
      // Loaded here: the workflow runtime loads the steps, and they load this queue.
      const { continueRunAfterAudit } = await import('@/services/callAudit/continueRun');
      await asPerson(data, async () => {
        // The error itself can name internal addresses: it stays in the log.
        if (gaveUp) await failCallAudit(auditId, 'The call could not be checked. Please try again.');
        await continueRunAfterAudit(auditId);
      });
    });
    checks.on('failed', (job, error) => {
      logger.error(`${TAG} The check of audit ${job.data.auditId} failed (attempt ${job.attemptsMade}):`, error);
      void this.giveUpWhenFailed(job);
    });
    continues.on('failed', (job, error) => {
      logger.error(`${TAG} The run of audit ${job.data.auditId} did not go on (attempt ${job.attemptsMade}):`, error);
    });

    logger.info(`${TAG} Consumer started (concurrency=${CONCURRENCY})`);
  }

  /** After the last try: has the audit marked failed, and the run go on. */
  private async giveUpWhenFailed(job: Bull.Job<CallAuditJobData>): Promise<void> {
    try {
      // A job with tries left is `delayed`. One that stalled too often is failed without its tries being used up.
      if (await job.isFailed()) await this.enqueueContinue({ ...job.data, gaveUp: true });
    } catch (error) {
      logger.error(`${TAG} Could not record that audit ${job.data.auditId} failed:`, error);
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
