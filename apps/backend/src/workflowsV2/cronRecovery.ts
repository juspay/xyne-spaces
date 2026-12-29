/**
 * Cold-start recovery of cron workflow schedules, one workspace's worth at a time. The worker runs it on boot,
 * behind ENABLE_WORKFLOWS_WORKER (worker.ts, through bypassAcl/appCoreServices.ts
 * restoreCronSchedulesInEveryWorkspaceData, which calls this inside each workspace's scope).
 *
 * Bull repeatables live in Redis, so a flushed or migrated Redis loses every schedule
 * while the workflows stay ACTIVE in postgres — silently, with no error anywhere and no
 * runs. Re-registering from the database on boot makes postgres the source of truth for
 * *what* is scheduled and Redis merely the mechanism.
 *
 * In the API, not the worker: each cron tick is queued with a scope token, which only the API can sign, and only
 * for the workspace it is working in.
 *
 * `schedule()` keeps a workflow's existing schedule until its new one is in, so this is safe to run on every boot,
 * and a refused add leaves the schedule as it was.
 */
import type { WorkflowRecord } from '@xyne/workflow-sdk';
import { logger } from '@/utils/logger';
import { BullSchedulerAdapter } from '@/workflowsV2/adapters/scheduler';
import { DEFAULT_CRON_TIMEZONE } from '@/workflowsV2/constants';

const scheduler = new BullSchedulerAdapter();

/**
 * Re-registers the cron schedule of each of `workflows` (ACTIVE, of `workspaceId`, whose scope this runs in).
 * A workflow that fails is logged and skipped. Returns how many were restored.
 */
export async function restoreWorkspaceCronSchedules(workflows: WorkflowRecord[], workspaceId: string): Promise<number> {
  let restored = 0;
  for (const workflow of workflows) {
    if (!workflow.config) continue;
    let trigger: { type?: string; config?: { expression?: string } } | undefined;
    try {
      trigger = (JSON.parse(workflow.config) as { trigger?: typeof trigger }).trigger;
    } catch {
      logger.warn(`[WORKFLOWS-CRON] workflow ${workflow.id} has unparseable config`);
      continue;
    }
    if (trigger?.type !== 'CRON' || !trigger.config?.expression) continue;

    // The scheduler adapter directly, not `activateWorkflow`: the workflow is already
    // ACTIVE in postgres and needs no re-authorization — the only thing missing is the
    // Redis entry. `activateWorkflow` would also demand a caller ctx, and a cold start
    // has none.
    try {
      await scheduler.schedule(workflow.id, trigger.config.expression, DEFAULT_CRON_TIMEZONE, workspaceId);
      restored++;
    } catch (err) {
      logger.error(`[WORKFLOWS-CRON] failed to restore cron for ${workflow.id}`, err);
    }
  }
  return restored;
}
