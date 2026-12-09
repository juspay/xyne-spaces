import { db } from '@/database/client';
import { WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import type { WorkflowTenant } from '@/workflowsV2/tenant';
import { asSystem } from './base';

/**
 * Read fallbacks for workflow work queued before it carried its tenant (workflowsV2/tenant.ts).
 * A job, repeatable or callback URL from before that change holds only an id, so its workspace
 * and user are read here as system, the one way to find them before a scope can open. New work
 * is stamped on the way out and never comes here. Delete once those old jobs have drained.
 */

/**
 * A run's tenant: its workspace, and its creator, or the workspace creator for a run started by
 * cron, webhook or event (no creator).
 */
export function legacyExecutionTenant(executionId: string): Promise<WorkflowTenant | null> {
  return asSystem(
    ['WorkflowExecution', 'Workspace'],
    'legacy workflow job or callback carries only an execution id; tenant read before any scope opens',
    async () => {
      const row = await db.workflowExecution.findFirst({
        where: { id: executionId, workflowType: WORKFLOWS_TYPE },
        select: { workspaceId: true, createdBy: true },
      });
      if (!row) return null;
      const userId = row.createdBy ?? (await workspaceCreator(row.workspaceId));
      return userId ? { workspaceId: row.workspaceId, userId } : null;
    },
  );
}

/** A cron workflow's tenant: its workspace, run as the workspace creator. */
export function legacyWorkflowTenant(workflowId: string): Promise<WorkflowTenant | null> {
  return asSystem(
    ['Workflow', 'Workspace'],
    'legacy workflow cron repeatable carries only a workflow id; tenant read before any scope opens',
    async () => {
      const row = await db.workflow.findFirst({
        where: { id: workflowId, workflowType: WORKFLOWS_TYPE },
        select: { workspaceId: true },
      });
      if (!row) return null;
      const userId = await workspaceCreator(row.workspaceId);
      return userId ? { workspaceId: row.workspaceId, userId } : null;
    },
  );
}

async function workspaceCreator(workspaceId: string): Promise<string | null> {
  const workspace = await db.workspace.findUnique({ where: { id: workspaceId }, select: { createdBy: true } });
  return workspace?.createdBy ?? null;
}
