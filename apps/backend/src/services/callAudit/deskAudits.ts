import { WorkflowEventType } from '@xyne/shared';
import { workflowRuntime } from '@/workflowsV2/runtime';
import { findPickedCalls, type Desk } from './deskCalls';
import type { CallAuditRequest } from './types';

/**
 * "Run audit" on the Call Audit page: one event with all the picked calls. The workflow that is on for
 * the desk (triggers/call-audit-requested.trigger.ts) takes them in one run.
 *
 * `skipped`: calls that can't be audited any more. `runId`: null when no workflow took them.
 */
export async function startDeskAudit(
  desk: Desk,
  { callIds, ruleBookId, requestedBy }: Omit<CallAuditRequest, 'deskId'>,
): Promise<{ started: number; skipped: number; runId: string | null }> {
  const picked = [...new Set(callIds)];
  const found = new Set((await findPickedCalls(desk, picked)).map(({ id }) => id));
  const calls = picked.filter((id) => found.has(id));
  const skipped = picked.length - calls.length;
  if (calls.length === 0) return { started: 0, skipped, runId: null };

  const payload: CallAuditRequest = { deskId: desk.channelId, ruleBookId, callIds: calls, requestedBy };
  const [runId] = await workflowRuntime.dispatchEvent({
    type: WorkflowEventType.CALL_AUDIT_REQUESTED,
    payload,
    metadata: { workspaceId: desk.workspaceId },
  });
  return { started: calls.length, skipped, runId: runId ?? null };
}
