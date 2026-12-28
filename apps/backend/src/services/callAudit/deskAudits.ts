import { WorkflowEventType } from '@xyne/shared';
import { db } from '@/database/client';
import { workflowRuntime } from '@/workflowsV2/runtime';
import { findPickedCalls, type Desk } from './deskCalls';
import { findPickedRecordings, recordingRef } from './recordings';
import type { CallAuditRequest } from './types';

/** What "Run audit" was pressed with: the desk's own calls, recordings uploaded for it, or both. */
type Picks = Pick<CallAuditRequest, 'ruleBookId' | 'requestedBy'> & { callIds: string[]; recordingIds: string[] };

/**
 * "Run audit" on the Call Audit page: one event with everything picked. The workflow that is on for
 * the desk (triggers/call-audit-requested.trigger.ts) takes it in one run. Every run is kept as an
 * audit of the desk (call_audit_runs), whose results the page shows (auditResults.ts).
 *
 * `skipped`: what can't be audited any more. `runId`: null when no workflow took them.
 */
export async function startDeskAudit(
  desk: Desk,
  { callIds, recordingIds, ruleBookId, requestedBy }: Picks,
): Promise<{ started: number; skipped: number; runId: string | null }> {
  const pickedCalls = [...new Set(callIds)];
  const pickedRecordings = [...new Set(recordingIds)];
  const [foundCalls, foundRecordings] = await Promise.all([findPickedCalls(desk, pickedCalls), findPickedRecordings(desk, pickedRecordings)]);
  const callsLeft = new Set(foundCalls.map(({ id }) => id));
  const recordingsLeft = new Set(foundRecordings);
  // As they were picked, the desk's calls first.
  const calls = [...pickedCalls.filter((id) => callsLeft.has(id)), ...pickedRecordings.filter((id) => recordingsLeft.has(id)).map(recordingRef)];
  const skipped = pickedCalls.length + pickedRecordings.length - calls.length;
  if (calls.length === 0) return { started: 0, skipped, runId: null };

  const payload: CallAuditRequest = { deskId: desk.channelId, ruleBookId, callIds: calls, requestedBy };
  const runIds = await workflowRuntime.dispatchEvent({
    type: WorkflowEventType.CALL_AUDIT_REQUESTED,
    payload,
    metadata: { workspaceId: desk.workspaceId },
  });
  if (runIds.length === 0) return { started: calls.length, skipped, runId: null };
  // More than one workflow can be on for the desk: each takes the calls in a run of its own.
  await db.callAuditRun.createMany({
    data: runIds.map((id) => ({
      id,
      workspaceId: desk.workspaceId,
      deskId: desk.channelId,
      ruleBookId,
      callCount: calls.length,
      requestedBy,
    })),
  });
  return { started: calls.length, skipped, runId: runIds[0] };
}
