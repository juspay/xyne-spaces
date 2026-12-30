/**
 * Consumer side of `@xyne/workflow-sdk`. Runs in the worker process only.
 *
 * The API process imports the same runtime but calls `initWorkflows()` for its producer
 * side alone — it enqueues, it never executes. This module is what registers the Bull
 * processors, so a workflow only runs where this is started.
 *
 * Two processors:
 *   execution queue → `processJob(executionId)`      one pass over a run
 *   cron queue      → `processCronTick(workflowId)`  ask a cron trigger if there is work
 */
import type Bull from 'bull';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { executionVisibleInWorkspace, workspaceForExecution, workspaceForWorkflow } from '@/bypassAcl/workflowServices';
import { runExecutionUnderServiceActor, runCronTickUnderServiceActor } from '@/bypassAcl/workflowOperations';
import {
  WORKFLOWS_JOB_NAME,
  workflowsQueue,
  type WorkflowsJobData,
} from '@/queues/workflowsQueue';
import {
  WORKFLOWS_CRON_JOB_NAME,
  workflowsCronQueue,
  type WorkflowsCronJobData,
} from '@/queues/workflowsCronQueue';
import { initWorkflows, persistence } from '@/workflowsV2/runtime';
import { BullSchedulerAdapter } from '@/workflowsV2/adapters/scheduler';
import { DEFAULT_CRON_TIMEZONE } from '@/workflowsV2/constants';
import { assertWorkflowTransitConfigured } from '@/workflowsV2/encryption/workflowTransit';

const CONCURRENCY = config.workflows.workerConcurrency;

const REPLICATION_SETTLE_MS = 300;

const REPLICATION_CATCHUP_MS = [600, 1000] as const;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const scheduler = new BullSchedulerAdapter();

class WorkflowsWorker {
  private isStarted = false;

  async start(): Promise<void> {
    if (this.isStarted) return;

    // A worker that cannot seal what it writes must not take jobs.
    assertWorkflowTransitConfigured();

    await initWorkflows();

    workflowsQueue
      .getQueue()
      .process(WORKFLOWS_JOB_NAME, CONCURRENCY, (job: Bull.Job<WorkflowsJobData>) =>
        this.runExecution(job.data),
      );

    workflowsCronQueue
      .getQueue()
      .process(WORKFLOWS_CRON_JOB_NAME, (job: Bull.Job<WorkflowsCronJobData>) =>
        this.runCronTick(job.data),
      );

    this.isStarted = true;
    logger.info(`[WORKFLOWS-WORKER] Started (execution concurrency ${String(CONCURRENCY)})`);

    await this.recoverCronSchedules();
  }

  /**
   * One pass over an execution.
   *
   * Everything inside `runAsServiceActor` — the executor's step writes, credential
   * resolution and attachment storage all go through `db` or the adapters, and every one
   * of them reads the ambient workspace. Without this wrapper the writes would either
   * throw for want of a context or, worse, land unscoped.
   *
   * `service` rather than `user` as the actor kind: this is work done on behalf of the
   * workspace, not a member — there is no caller at execution time, which is exactly why
   * the SDK carries the tenant on the resource.
   */
  private async runExecution({ executionId, workspaceId: carried }: WorkflowsJobData): Promise<void> {
    // The job's own workspace when it carries one (read in that scope); else the cross-workspace
    // lookup, for jobs queued with no context or before the payload carried it.
    const resolve = async (): Promise<string | null> =>
      carried
        ? ((await executionVisibleInWorkspace(executionId, carried)) ? carried : null)
        : workspaceForExecution(executionId);
    await wait(REPLICATION_SETTLE_MS);
    let workspaceId = await resolve();
    let waited = REPLICATION_SETTLE_MS;
    for (const ms of REPLICATION_CATCHUP_MS) {
      if (workspaceId) break;
      await wait(ms);
      waited += ms;
      workspaceId = await resolve();
    }

    if (!workspaceId) {
      logger.info(
        `[WORKFLOWS-WORKER] execution ${executionId} not found or not an SDK run after ` +
          `${String(waited)}ms — skipping`,
      );
      return;
    }

    if (waited > REPLICATION_SETTLE_MS) {
      logger.info(
        `[WORKFLOWS-WORKER] execution ${executionId} appeared after ${String(waited)}ms — replication lag`,
      );
    }

    // Sealed columns reach the run as ciphertext (read as UnreadableString, never decrypted); steps
    // seal what they write on the worker's own lane (workflowTransit.ts) or through compose. No
    // plaintext to or from batch-decrypt/batch-encrypt.
    const result = await runExecutionUnderServiceActor(executionId, workspaceId);
    logger.info(
      `[WORKFLOWS-WORKER] execution ${executionId} → ${result.status}` +
        ('reason' in result && result.reason ? ` (${result.reason})` : ''),
    );
  }

  /**
   * One cron tick. Creating the execution happens inside `processCronTick`, so this needs
   * the same tenant context as a run — the row it writes is a workflow execution like any
   * other.
   */
  private async runCronTick({ workflowId, workspaceId: carried }: WorkflowsCronJobData): Promise<void> {
    // The workflow row's workspace. A tick that carries another one is not for this workflow.
    const workspaceId = await workspaceForWorkflow(workflowId);
    if (!workspaceId) {
      logger.info(
        `[WORKFLOWS-WORKER] cron tick for unknown workflow ${workflowId} — skipping`,
      );
      return;
    }
    if (carried && carried !== workspaceId) {
      logger.warn(
        `[WORKFLOWS-WORKER] cron tick for workflow ${workflowId} carries workspace ${carried}, the workflow is in ${workspaceId} — skipping`,
      );
      return;
    }

    const executionId = await runCronTickUnderServiceActor(workflowId, workspaceId);
    if (executionId) {
      logger.info(`[WORKFLOWS-WORKER] cron tick for ${workflowId} started ${executionId}`);
    }
  }

  /**
   * Cold-start recovery.
   *
   * Bull repeatables live in Redis, so a flushed or migrated Redis loses every schedule
   * while the workflows stay ACTIVE in postgres — silently, with no error anywhere and no
   * runs. Re-registering from the database on boot makes postgres the source of truth for
   * *what* is scheduled and Redis merely the mechanism.
   *
   * `schedule()` unschedules first, so this is safe to run on every boot.
   */
  private async recoverCronSchedules(): Promise<void> {
    try {
      const active = await persistence.listAllActiveWorkflows();
      let restored = 0;

      for (const workflow of active) {
        if (!workflow.config) continue;
        let trigger: { type?: string; config?: { expression?: string } } | undefined;
        try {
          trigger = (JSON.parse(workflow.config) as { trigger?: typeof trigger }).trigger;
        } catch {
          logger.warn(`[WORKFLOWS-WORKER] workflow ${workflow.id} has unparseable config`);
          continue;
        }
        if (trigger?.type !== 'CRON' || !trigger.config?.expression) continue;

        // The scheduler adapter directly, not `activateWorkflow`: the workflow is already
        // ACTIVE in postgres and needs no re-authorization — the only thing missing is the
        // Redis entry. `activateWorkflow` would also demand a caller ctx, and a cold start
        // has none.
        try {
          await scheduler.schedule(workflow.id, trigger.config.expression, DEFAULT_CRON_TIMEZONE, workflow.attributes?.workspaceId);
          restored++;
        } catch (err) {
          logger.error(`[WORKFLOWS-WORKER] failed to restore cron for ${workflow.id}`, err);
        }
      }

      if (restored > 0) {
        logger.info(`[WORKFLOWS-WORKER] Cold-start: restored ${String(restored)} cron schedule(s)`);
      }
    } catch (err) {
      logger.error(
        '[WORKFLOWS-WORKER] Cold-start cron recovery failed — cron workflows may not fire until the next restart',
        err,
      );
    }
  }

  async stop(): Promise<void> {
    if (!this.isStarted) return;
    await workflowsQueue.close();
    await workflowsCronQueue.close();
    this.isStarted = false;
    logger.info('[WORKFLOWS-WORKER] Stopped');
  }
}

export const workflowsWorker = new WorkflowsWorker();
