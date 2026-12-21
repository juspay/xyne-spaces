// Where DLP scan jobs come from on the live path. Two hooks cover every write of a scanned
// column, so no write path has to remember to enqueue:
//
//   1. a Prisma middleware on the shared client (database/middleware/dlpEnqueue.ts: every Prisma
//      write, from REST, services and workers);
//   2. the Zero transaction wrapper (every `tx.mutate.<table>.<op>` of a Zero mutation).
//
// Both run inside the writer's transaction, so the job is added with a short delay and the worker
// retries a create it cannot see yet. Bulk writes without ids (createMany without ids, updateMany)
// are left to the sweeper. The hooks never throw and never wait on DLP.
import { dlpConfigured } from './dlpConfig';
import { DLP_ACTIVITY_TYPES, DLP_FORM_VALUE_ENTITY_TYPES } from './entityRegistry';
import type { DlpEntityType, DlpScanReason, EntityRef } from './types';

/** The DLP worker's own writes (the tokenized write-back) must not enqueue a scan of themselves. */
export const DLP_WORKER_ACTOR = 'dlp-worker';

export type DlpRow = Record<string, unknown>;
type Row = DlpRow;
export type DlpTable = 'messages' | 'tickets' | 'emails' | 'form_entity_values' | 'ticket_activities';

export const DLP_MODEL_TABLES: Record<string, DlpTable> = {
  Message: 'messages',
  Ticket: 'tickets',
  Email: 'emails',
  FormEntityValues: 'form_entity_values',
  TicketActivity: 'ticket_activities',
};
export const DLP_ID_COLUMN: Record<DlpTable, string> = {
  messages: 'messageId',
  tickets: 'id',
  emails: 'id',
  form_entity_values: 'id',
  ticket_activities: 'id',
};

export const isDlpRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
export const dlpStr = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
/** A written value: `x`, or Prisma's `{ set: x }`. Null and undefined are "not written". */
const written = (data: Row, column: string): boolean => {
  const value = data[column];
  return value !== undefined && value !== null && !(isDlpRow(value) && 'set' in value && value.set === null);
};

/** Which scanned columns a write touches. `isCreate` rows of tables without a scanned column list are filtered here. */
export function dlpEntityTypesForWrite(table: DlpTable, data: Row, isCreate: boolean): DlpEntityType[] {
  switch (table) {
    case 'messages':
      return written(data, 'content') ? ['message'] : [];
    case 'tickets':
      return [...(written(data, 'title') ? (['ticket_title'] as const) : []), ...(written(data, 'description') ? (['ticket'] as const) : [])];
    case 'emails':
      return [...(written(data, 'body') ? (['email'] as const) : []), ...(written(data, 'subject') ? (['email_subject'] as const) : [])];
    case 'form_entity_values': {
      const entityType = dlpStr(data.entityType);
      if (entityType && !(DLP_FORM_VALUE_ENTITY_TYPES as readonly string[]).includes(entityType)) {
        return [];
      }
      return written(data, 'textValue') ? ['form_value'] : [];
    }
    case 'ticket_activities':
      // Activity rows are never edited.
      return isCreate && (DLP_ACTIVITY_TYPES as readonly string[]).includes(dlpStr(data.activityType) ?? '') ? ['ticket_activity'] : [];
  }
}

export function enqueueDlpWrite(table: DlpTable, data: Row, id: string | null, workspaceId: string | null, reason: DlpScanReason): void {
  if (!id || !workspaceId) {
    return;
  }
  const refs: EntityRef[] = dlpEntityTypesForWrite(table, data, reason === 'create').map(entityType => ({ entityType, entityId: id, workspaceId }));
  if (refs.length > 0) {
    // Imported on use: this module is loaded by database/client.ts, before the queue's own imports are ready.
    void import('@/queues/dlpScanQueue').then(({ dlpScanQueue }) => dlpScanQueue.enqueueMany(refs, reason)).catch(() => undefined);
  }
}

/** Hook 2: called by the Zero transaction wrapper after a `tx.mutate.<table>.<op>` succeeds. */
export function enqueueDlpForZeroWrite(table: string, operation: string, args: unknown, workspaceId: string | null | undefined): void {
  try {
    if (!dlpConfigured() || !(table in DLP_ID_COLUMN) || !isDlpRow(args) || !['insert', 'update', 'upsert'].includes(operation)) {
      return;
    }
    const t = table as DlpTable;
    enqueueDlpWrite(t, args, dlpStr(args[DLP_ID_COLUMN[t]]), dlpStr(args.workspaceId) ?? workspaceId ?? null, operation === 'insert' ? 'create' : 'update');
  } catch {
    // never into the mutation
  }
}
