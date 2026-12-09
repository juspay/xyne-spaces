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
import { legacyExecutionTenant, legacyWorkflowTenant } from '@/bypassAcl/workflowServices';
import { listActiveWorkspaces } from '@/bypassAcl/workspaceServices';
import { runWithContext } from '@/database/tenant/context';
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
import { initWorkflows, persistence, workflowRuntime } from '@/workflowsV2/runtime';
import { runAsWorkflowTenant, stampedTenant, type WorkflowTenant } from '@/workflowsV2/tenant';
import { BullSchedulerAdapter } from '@/workflowsV2/adapters/scheduler';
import { DEFAULT_CRON_TIMEZONE } from '@/workflowsV2/constants';

const CONCURRENCY = config.workflows.workerConcurrency;

const REPLICATION_SETTLE_MS = 300;

const REPLICATION_CATCHUP_MS = [600, 1000] as const;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const scheduler = new BullSchedulerAdapter();

class WorkflowsWorker {
  private isStarted = false;

  async start(): Promise<void> {
    if (this.isStarted) return;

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
   * Everything runs in the run's tenant, stamped on the job when it was queued
   * (workflowsV2/tenant.ts): the executor's step writes, credential resolution and
   * attachment storage all go through `db` or the adapters, and every one of them reads
   * the ambient workspace.
   */
  private async runExecution(data: WorkflowsJobData): Promise<void> {
    const { executionId } = data;
    await wait(REPLICATION_SETTLE_MS);
    let tenant = await this.visibleExecutionTenant(data);
    let waited = REPLICATION_SETTLE_MS;
    for (const ms of REPLICATION_CATCHUP_MS) {
      if (tenant) break;
      await wait(ms);
      waited += ms;
      tenant = await this.visibleExecutionTenant(data);
    }

    if (!tenant) {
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

    const result = await runAsWorkflowTenant(tenant, () => workflowRuntime.processJob(executionId));
    logger.info(
      `[WORKFLOWS-WORKER] execution ${executionId} → ${result.status}` +
        ('reason' in result && result.reason ? ` (${result.reason})` : ''),
    );
  }

  /**
   * The run's tenant once its row is visible in that workspace, or null while it is not
   * (replication lag, deleted, not an SDK run). A job queued before stamping reads it instead.
   */
  private async visibleExecutionTenant(data: WorkflowsJobData): Promise<WorkflowTenant | null> {
    const stamped = stampedTenant(data);
    if (!stamped) return legacyExecutionTenant(data.executionId);
    const visible = await runAsWorkflowTenant(stamped, () => persistence.getExecution(data.executionId));
    return visible ? stamped : null;
  }

  /**
   * One cron tick. Creating the execution happens inside `processCronTick`, so this needs
   * the same tenant context as a run — the row it writes is a workflow execution like any
   * other. The tenant was stamped on the repeatable when it was scheduled.
   */
  private async runCronTick(data: WorkflowsCronJobData): Promise<void> {
    const { workflowId } = data;
    const tenant = stampedTenant(data) ?? (await legacyWorkflowTenant(workflowId));
    if (!tenant) {
      logger.info(
        `[WORKFLOWS-WORKER] cron tick for unknown workflow ${workflowId} — skipping`,
      );
      return;
    }

    const executionId = await runAsWorkflowTenant(tenant, () => workflowRuntime.processCronTick(workflowId));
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
   * `schedule()` unschedules first, so this is safe to run on every boot. Each workspace's
   * workflows are read and re-scheduled in that workspace's own scope, as its creator, so the
   * repeatable is stamped with that tenant.
   */
  private async recoverCronSchedules(): Promise<void> {
    try {
      let restored = 0;
      for (const ws of await listActiveWorkspaces()) {
        restored += await runWithContext({ userId: ws.createdBy, workspaceId: ws.id }, () =>
          this.recoverWorkspaceCronSchedules(),
        );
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

  /** Re-registers the current workspace's cron workflows; returns how many. */
  private async recoverWorkspaceCronSchedules(): Promise<number> {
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
        await scheduler.schedule(workflow.id, trigger.config.expression, DEFAULT_CRON_TIMEZONE);
        restored++;
      } catch (err) {
        logger.error(`[WORKFLOWS-WORKER] failed to restore cron for ${workflow.id}`, err);
      }
    }
    return restored;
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
