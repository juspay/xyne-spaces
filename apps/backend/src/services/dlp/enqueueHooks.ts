// Where DLP scan jobs come from on the live path. Two hooks cover every write of a scanned
// column, so no write path has to remember to enqueue:
//
//   1. a Prisma middleware on the shared client (database/middleware/dlpEnqueue.ts: every Prisma
//      write, from REST, services and workers);
//   2. the Zero transaction wrapper (every `tx.mutate.<table>.<op>` of a Zero mutation).
//
// This file only works out WHICH scanned columns a write touched. It reads and writes nothing,
// so it can be loaded by the database client and by the Zero wrapper. What is done with a write
// is in writeSink.ts (flushDlpWrites): the column is recorded as PENDING in dlp_field_state, the
// durable record the sweeper goes by, and then a scan job is queued.
//   - A Zero mutation collects its writes, as it collects its audit and search jobs, and
//     zero/server.ts flushes them once the mutation is known to have succeeded.
//   - A Prisma write hands its write to the sink the process installed at start (setDlpWriteSink).
// Bulk writes without ids (createMany without ids, updateMany) are found by the sweeper's own
// picks. The hooks never throw and never wait on DLP.
import { DLP_ACTIVITY_TYPES, DLP_FORM_VALUE_ENTITY_TYPES } from './entityRegistry';
import { dlpConfigured, type DlpEntityType, type DlpScanReason, type EntityRef } from './types';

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
      // Activity rows are never edited. An upsert counts as a create: it may have made the row.
      return isCreate && (DLP_ACTIVITY_TYPES as readonly string[]).includes(dlpStr(data.activityType) ?? '') ? ['ticket_activity'] : [];
  }
}

/** The scanned columns a write touches, as refs; empty when it touches none or names no row. `mayCreate`: the write may have made the row. */
export function dlpRefsForWrite(table: DlpTable, data: Row, id: string | null, workspaceId: string | null, mayCreate: boolean): EntityRef[] {
  if (!id || !workspaceId) {
    return [];
  }
  return dlpEntityTypesForWrite(table, data, mayCreate).map(entityType => ({ entityType, entityId: id, workspaceId }));
}

/** The scanned columns one write touched, and why they are scanned. */
export interface DlpWrite {
  refs: EntityRef[];
  reason: DlpScanReason;
}

/** What a process does with a write: installed once at start, where the queue is set up. */
export type DlpWriteSink = (writes: readonly DlpWrite[]) => Promise<void>;
let sink: DlpWriteSink | null = null;
export function setDlpWriteSink(next: DlpWriteSink | null): void {
  sink = next;
}

/**
 * Hook 1 (Prisma): hands the written columns to the process's sink. The middleware does not wait
 * for it. With no sink installed (a script, a test) nothing is done and the sweeper finds the
 * row. Never throws.
 */
export function recordDlpWrite(table: DlpTable, data: Row, id: string | null, workspaceId: string | null, reason: DlpScanReason, mayCreate = reason === 'create'): void {
  try {
    const refs = dlpRefsForWrite(table, data, id, workspaceId, mayCreate);
    if (refs.length > 0 && sink) {
      void sink([{ refs, reason }]).catch(() => undefined);
    }
  } catch {
    // never into the write
  }
}

/**
 * Hook 2 (Zero): the scanned columns a `tx.mutate.<table>.<op>` touched, or null. The wrapper
 * collects them per mutation; nothing is written here. Never throws into the mutation.
 */
export function dlpWriteOfZeroOp(table: string, operation: string, args: unknown, workspaceId: string | null | undefined): DlpWrite | null {
  try {
    if (!dlpConfigured() || !(table in DLP_ID_COLUMN) || !isDlpRow(args) || !['insert', 'update', 'upsert'].includes(operation)) {
      return null;
    }
    const t = table as DlpTable;
    const refs = dlpRefsForWrite(t, args, dlpStr(args[DLP_ID_COLUMN[t]]), dlpStr(args.workspaceId) ?? workspaceId ?? null, operation !== 'update');
    return refs.length > 0 ? { refs, reason: operation === 'insert' ? 'create' : 'update' } : null;
  } catch {
    return null;
  }
}
