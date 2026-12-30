import type { CallAuditRun } from '@prisma/client';
import { WorkflowEventType } from '@xyne/shared';
import { db } from '@/database/client';
import { workflowRuntime } from '@/workflowsV2/runtime';
import { findPickedCalls, type Desk } from './deskCalls';
import { findPickedRecordings, recordingRef, type Uploader } from './recordings';
import type { CallAuditRequest } from './types';

/** `skipped`: what can't be audited any more. `runId`: null when no workflow took the rest. */
export interface StartedAudit {
  started: number;
  skipped: number;
  runId: string | null;
}

/**
 * "Run audit" on the Call Audit page: one event with everything picked. The workflow that is on for a
 * desk (triggers/call-audit-requested.trigger.ts) takes it in one run: of `deskIds`, the first desk that
 * has one. Every run is kept as an audit (call_audit_runs), whose results the page shows (auditResults.ts).
 */
async function startRun(
  audit: Pick<CallAuditRun, 'workspaceId' | 'deskId' | 'ruleBookId' | 'requestedBy'>,
  callIds: string[],
  deskIds: string[],
): Promise<string | null> {
  if (callIds.length === 0) return null;
  const { workspaceId, ruleBookId, requestedBy } = audit;
  for (const deskId of deskIds) {
    const payload: CallAuditRequest = { deskId, ruleBookId, callIds, requestedBy };
    const runIds = await workflowRuntime.dispatchEvent({ type: WorkflowEventType.CALL_AUDIT_REQUESTED, payload, metadata: { workspaceId } });
    if (runIds.length === 0) continue;
    // More than one workflow can be on for the desk: each takes the calls in a run of its own.
    await db.callAuditRun.createMany({ data: runIds.map((id) => ({ ...audit, id, callCount: callIds.length })) });
    return runIds[0];
  }
  return null;
}

/** Audits calls of the desk, in the order they were picked. */
export async function startDeskAudit(desk: Desk, callIds: string[], ruleBookId: string, requestedBy: string): Promise<StartedAudit> {
  const { workspaceId, channelId: deskId } = desk;
  const picked = [...new Set(callIds)];
  const left = new Set((await findPickedCalls(desk, picked)).map(({ id }) => id));
  const calls = picked.filter((id) => left.has(id));
  const runId = await startRun({ workspaceId, deskId, ruleBookId, requestedBy }, calls, [deskId]);
  return { started: calls.length, skipped: picked.length - calls.length, runId };
}

/** Audits a person's uploads. They have no desk, so the workflow of one of the desks that person manages, `deskIds`, takes them. */
export async function startRecordingsAudit(uploader: Uploader, recordingIds: string[], ruleBookId: string, deskIds: string[]): Promise<StartedAudit> {
  const { workspaceId, userId: requestedBy } = uploader;
  const picked = [...new Set(recordingIds)];
  const left = new Set(await findPickedRecordings(uploader, picked));
  const recordings = picked.filter((id) => left.has(id)).map(recordingRef);
  const runId = await startRun({ workspaceId, deskId: null, ruleBookId, requestedBy }, recordings, deskIds);
  return { started: recordings.length, skipped: picked.length - recordings.length, runId };
}
