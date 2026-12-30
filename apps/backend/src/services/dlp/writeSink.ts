// What happens to a write of a scanned column (see enqueueHooks.ts for where writes come from).
//
//   a. The column is recorded as PENDING in dlp_field_state. This is the durable record: the
//      sweeper picks PENDING rows by age, so a queue job that is lost or never added loses nothing.
//   b. A scan job is queued, so the scan runs in about a second and not at the next sweep.
//
// The record is written right after the write, not in the write's own transaction: the state
// table is outside the Zero graph, like the audit tables, whose trail is flushed the same way.
// If the process stops between the write and the record, the row has no state row, and the
// sweeper's check of the scanned tables for rows with no state finds it.
//
// What DLP covers: text as it is stored, and everything sent after its scan. Nothing waits for
// the scan: a send that the write itself sets off (a notification preview, an automation's
// webhook, an AI call on the new message) can run before the scan and then carries the text as
// it was written. The scan follows in about a second.
import { markDlpPending } from '@/bypassAcl/dlpServices';
import { dlpScanQueue } from '@/queues/dlpScanQueue';
import { logger } from '@/utils/logger';
import { dlpModeOf } from './dlpConfig';
import { dlpMetrics } from './dlpMetrics';
import type { DlpWrite } from './enqueueHooks';
import type { DlpScanReason, EntityRef } from './types';

/**
 * Whether DLP is on for the workspace. When the settings cannot be read the answer is yes: the
 * write is recorded and the worker, which reads the settings again, decides.
 */
async function dlpOnFor(workspaceId: string): Promise<boolean> {
  try {
    return (await dlpModeOf(workspaceId)) !== 'off';
  } catch {
    return true;
  }
}

/** Records the writes as PENDING, then queues their scans. Never throws: a save must not fail or wait because of DLP. */
export async function flushDlpWrites(writes: readonly DlpWrite[]): Promise<void> {
  // One entry per column, however often the mutation wrote it; a create stays a create.
  const byColumn = new Map<string, { ref: EntityRef; reason: DlpScanReason }>();
  for (const { refs, reason } of writes) {
    for (const ref of refs) {
      const key = `${ref.entityType}:${ref.entityId}`;
      if (byColumn.get(key)?.reason !== 'create') {
        byColumn.set(key, { ref, reason });
      }
    }
  }
  if (byColumn.size === 0) {
    return;
  }
  try {
    const entries = [...byColumn.values()];
    if (!(await dlpOnFor(entries[0].ref.workspaceId))) {
      return;
    }
    const refs = entries.map(entry => entry.ref);
    try {
      await markDlpPending(refs);
    } catch (error) {
      dlpMetrics.pendingRecordFailed();
      logger.error('[dlp] could not record a written column as PENDING; the sweeper finds the row by its own check', {
        entityType: refs[0].entityType,
        entityId: refs[0].entityId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
    for (const { ref, reason } of entries) {
      try {
        await dlpScanQueue.add(ref, reason);
      } catch (error) {
        dlpMetrics.enqueueFailed(reason);
        logger.warn('[dlp] could not queue a scan; the sweeper picks the row up from its PENDING record', {
          entityType: ref.entityType,
          entityId: ref.entityId,
          error: error instanceof Error ? error.message : 'unknown',
        });
      }
    }
  } catch {
    // never into the caller
  }
}
