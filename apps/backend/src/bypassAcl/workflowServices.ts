import type { WorkflowRecord } from '@xyne/workflow-sdk';
import { db } from '@/database/client';
import { WORKFLOWS_SCOPE, WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import { toWorkflowRecord, WITH_LIVE_VERSION } from '@/workflowsV2/utils';
import { asService, asSystem } from './base';

/**
 * Relocated from workflowsV2/agents/callback.ts. Resolve which tenant to become BEFORE opening
 * a scope — a callback arrives with nothing but an id, same ordering constraint as the worker.
 */
export function findWorkflowExecutionForCallback(executionId: string) {
  return asSystem(
    ['WorkflowExecution'],
    'callback arrives with only an execution id — workspace must be resolved before a scope can open',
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
    ['Workflow', 'WorkflowVersion'],
    'dispatched event has no caller — the origin workspace arrives in eventScope and is applied explicitly',
    async () => {
      const rows = await db.workflow.findMany({
        where: {
          ...WORKFLOWS_SCOPE,
          eventType,
          status: 'ACTIVE',
          ...(workspaceId ? { workspaceId } : {}),
        },
        include: WITH_LIVE_VERSION,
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
  return asSystem(
    ['Workflow'],
    'folder deletion must be blocked by every workflow inside it, including ones the caller cannot see',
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

/** Same as workspaceForExecution, for the cron queue's workflowId instead of an executionId. */
export function workspaceForWorkflow(workflowId: string): Promise<string | null> {
  return asSystem(
    ['Workflow'],
    'worker job carries only a workflow id — workspace must be resolved before any scope opens',
    async () => {
      const row = await db.workflow.findFirst({
        where: { id: workflowId, workflowType: WORKFLOWS_TYPE },
        select: { workspaceId: true },
      });
      return row?.workspaceId ?? null;
    },
  );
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
