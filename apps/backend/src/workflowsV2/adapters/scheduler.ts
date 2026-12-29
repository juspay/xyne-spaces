/**
 * `SchedulerAdapter` for `@xyne/workflow-sdk`, over Bull repeatable jobs.
 *
 * Called by the runtime when a CRON-triggered workflow is activated or deactivated. It
 * only registers and removes schedules — a firing tick is consumed by the worker, which
 * hands it to `WorkflowRuntime.processCronTick()`. Same split as the execution queue:
 * the adapter puts work in, the worker takes it out.
 */
import type Bull from 'bull';
import type { SchedulerAdapter } from '@xyne/workflow-sdk';
import { logger } from '@/utils/logger';
import { currentWorkspaceId } from '@/database/tenant/context';
import { childScopeToken } from '@/queues/jobScopeHooks';
import {
  WORKFLOWS_CRON_JOB_NAME,
  workflowsCronQueue,
  type WorkflowsCronJobData,
} from '@/queues/workflowsCronQueue';

export class BullSchedulerAdapter implements SchedulerAdapter {
  /**
   * Register (or re-register) a workflow's cron schedule.
   *
   * **Leaves the workflow with exactly one schedule.** `docs/guidelines/JOBS.md` calls this out, and
   * it is not merely hygiene here: `schedule()` is called on every activation, so a
   * workflow edited from `0 9 * * *` to `0 10 * * *` and re-activated would otherwise hold
   * *both* repeatables and fire twice a day. Duplicate schedules are the classic Bull
   * repeatable bug and they are invisible until someone notices double runs.
   *
   * **The old schedule goes only once the new one is in.** The add is the step that can be refused (a job's
   * scope token is signed only in the API, inside the workflow's workspace: queues/jobScopeHooks.ts), so the new
   * repeatable is added first and the other ones are removed after it. A refused add leaves the workflow with the
   * schedule it had. A schedule identical to the new one (same cron and timezone) is the exception: Bull would keep
   * its pending tick and that tick's data, so it is replaced, after checking that the new tick's token can be signed.
   */
  async schedule(workflowId: string, cronExpression: string, timezone?: string, workspaceId?: string): Promise<void> {
    // The tick carries its workspace: the one passed, else the caller's context. Without either, the worker falls
    // back to looking it up.
    const scopeWorkspaceId = workspaceId ?? currentWorkspaceId();

    const queue = workflowsCronQueue.getQueue();
    const data: WorkflowsCronJobData = { workflowId, ...(scopeWorkspaceId ? { workspaceId: scopeWorkspaceId } : {}) };
    const isNew = (job: Bull.JobInformation): boolean =>
      job.name === WORKFLOWS_CRON_JOB_NAME && job.cron === cronExpression && (job.tz || undefined) === (timezone || undefined);

    const existing = (await queue.getRepeatableJobs()).filter((job) => job.id === workflowId);
    const identical = existing.filter(isNew);
    if (identical.length > 0) {
      // Throws, before anything is removed, when the tick's token cannot be signed here.
      await childScopeToken(queue.name, { kind: 'workflow', id: workflowId });
      for (const job of identical) {
        await queue.removeRepeatableByKey(job.key);
      }
    }

    await queue.add(WORKFLOWS_CRON_JOB_NAME, data, {
      repeat: {
        cron: cronExpression,
        ...(timezone ? { tz: timezone } : {}),
      },
      // Names the repeatable so `unschedule` can find it again. Bull composes its repeat
      // key from name + id + cron + tz, which is why removal matches on our id
      // rather than reconstructing that key: the cron may have changed since.
      jobId: workflowId,
    });

    const stale = existing.filter((job) => !isNew(job));
    for (const job of stale) {
      await queue.removeRepeatableByKey(job.key);
    }

    logger.info(
      `[WORKFLOWS-CRON] scheduled workflow ${workflowId}: ${cronExpression}` +
        (timezone ? ` (${timezone})` : '') +
        (stale.length > 0 ? ` (replaced ${String(stale.length)} earlier schedule(s))` : ''),
    );
  }

  /**
   * Remove a workflow's schedule.
   *
   * Matches repeatables by **our** `jobId` and removes by Bull's own key, rather than
   * calling `removeRepeatable(name, { cron, tz })`. That form needs the *original* cron
   * and timezone to reconstruct the key, which the caller does not have on deactivation —
   * and would silently no-op if the expression had since been edited, leaving an orphaned
   * schedule firing against a deactivated workflow.
   *
   * Safe to call when nothing is scheduled: deactivate runs for every trigger type.
   */
  async unschedule(workflowId: string): Promise<void> {
    const queue = workflowsCronQueue.getQueue();
    const repeatables = await queue.getRepeatableJobs();
    const mine = repeatables.filter((job) => job.id === workflowId);

    for (const job of mine) {
      await queue.removeRepeatableByKey(job.key);
    }

    if (mine.length > 0) {
      logger.info(
        `[WORKFLOWS-CRON] unscheduled workflow ${workflowId}` +
          (mine.length > 1 ? ` (removed ${String(mine.length)} duplicate schedules)` : ''),
      );
    }
  }
}
