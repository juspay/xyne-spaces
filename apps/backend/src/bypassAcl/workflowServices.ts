import type { WorkflowRecord } from '@xyne/workflow-sdk';
import { db } from '@/database/client';
import { WORKFLOWS_SCOPE, WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import { toWorkflowRecord } from '@/workflowsV2/utils';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { asService, asSystem, inWorkspace } from './base';

/**
 * Relocated from workflowsV2/agents/callback.ts. The run a callback answers, when it has no creator
 * to read it as (cron and event runs). Read in the workspace the callback URL carries: a run of
 * another workspace is not found.
 */
export function findWorkflowExecutionForCallback(executionId: string, workspaceId: string) {
  return inWorkspace(
    ['WorkflowExecution'],
    'claw callback of a run with no creator to read it as (cron and event runs)',
    { userId: 'workflows-claw-callback', workspaceId, auditUserId: null },
    async () =>
      await db.workflowExecution.findFirst({
        where: { id: executionId, workflowType: WORKFLOWS_TYPE },
        select: { workspaceId: true, createdBy: true },
      }),
  );
}

/**
 * Relocated from workflowsV2/adapters/persistence.ts's findActiveWorkflows. SYSTEM event
 * routing, not user authorization. A dispatched event has no caller, so this must not be
 * reduced to anyone's workspace by the ambient scope. The event's origin workspace arrives in
 * `eventScope` and is applied explicitly.
 */
export async function findActiveWorkflowsQuery(
  eventType: string,
  eventScope: Record<string, unknown>,
): Promise<WorkflowRecord[]> {
  const workspaceId =
    typeof eventScope['workspaceId'] === 'string' ? eventScope['workspaceId'] : undefined;

  return asSystem(
    ['Workflow'],
    'dispatched event has no caller — the origin workspace arrives in eventScope and is applied explicitly',
    async () => {
      const rows = await db.workflow.findMany({
        where: {
          ...WORKFLOWS_SCOPE,
          eventType,
          status: 'ACTIVE',
          ...(workspaceId ? { workspaceId } : {}),
        },
      });
      return rows.map(toWorkflowRecord);
    },
  );
}

/**
 * Relocated from persistence.ts's countWorkflowsInFolder. SYSTEM integrity read — deletion is
 * blocked while a folder holds ANY workflow, including ones the caller cannot see. Counting only
 * visible rows would let a caller delete a folder out from under someone else's workflows.
 */
export function countWorkflowsInFolderQuery(folderId: string): Promise<number> {
  return inWorkspace(
    ['Workflow'],
    'folder deletion must be blocked by every workflow inside it, including ones the caller cannot see',
    currentWorkspaceScope(),
    async () => await db.workflow.count({ where: { folderId, ...WORKFLOWS_SCOPE } }),
  );
}

/**
 * Relocated from workers/workflowsWorker.ts. Resolve which workspace a job acts as, BEFORE any
 * tenant context is open — a job arrives with nothing but an id, and the process cannot know
 * which tenant to become until it has read a row, which it cannot do while scoped. Fallback only:
 * jobs queued with their workspaceId skip it (queued with no context, or before the payload
 * carried it).
 */
export function workspaceForExecution(executionId: string): Promise<string | null> {
  return asSystem(
    ['WorkflowExecution'],
    'worker job carries only an execution id — workspace must be resolved before any scope opens',
    async () => {
      const row = await db.workflowExecution.findFirst({
        where: { id: executionId, workflowType: WORKFLOWS_TYPE },
        select: { workspaceId: true },
      });
      return row?.workspaceId ?? null;
    },
  );
}

/** Whether a cron tick's workflow is in the workspace the tick carries. Read in that workspace: another one's is not found. */
export async function workflowExistsInWorkspace(workflowId: string, workspaceId: string): Promise<boolean> {
  const row = await inWorkspace(
    ['Workflow'],
    'workflow cron tick: is the workflow in the workspace the tick carries',
    { userId: 'workflows-worker', workspaceId, auditUserId: null },
    async () =>
      await db.workflow.findFirst({
        where: { id: workflowId, workflowType: WORKFLOWS_TYPE },
        select: { id: true },
      }),
  );
  return row !== null;
}

/**
 * Whether an execution is visible yet in its workspace. The job carries the workspace, so this
 * reads inside that workspace's scope; the worker polls it to ride out replication lag on a
 * freshly created run.
 */
export async function executionVisibleInWorkspace(executionId: string, workspaceId: string): Promise<boolean> {
  const row = await asService(
    ['WorkflowExecution'],
    'workflow worker: is the queued execution visible yet in the job\'s own workspace (replication lag)',
    'workflows-worker',
    workspaceId,
    async () =>
      await db.workflowExecution.findUnique({
        where: { id: executionId, workflowType: WORKFLOWS_TYPE },
        select: { id: true },
      }),
  );
  return row !== null;
}
