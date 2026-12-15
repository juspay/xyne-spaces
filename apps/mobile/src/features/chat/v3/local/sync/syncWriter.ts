import { reportDbFailed } from '../../observability/localDbSink';
import type { ChatDb } from '../db/open';
import { recordEvent } from '../perf/timeline';
import { markAnswered } from '../scope';
import { persistWindow } from './persistWindow';
import type { ConfirmedSpan } from './spans';

type Job = () => Promise<void>;

/** Runs jobs one at a time; a newer job of the same kind replaces one still waiting. */
export function createSyncWriter(): (kind: string, job: Job) => void {
  const waiting = new Map<string, Job>();
  let running = false;
  const drain = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
        waiting.delete(next.value[0]);
        await next.value[1]();
      }
    } finally {
      running = false;
    }
  };
  return (kind, job) => {
    waiting.set(kind, job);
    void drain();
  };
}

export type SyncWriter = ReturnType<typeof createSyncWriter>;

/**
 * Queues one Zero result for SQLite; `onWritten` runs after the write settles.
 * An `unverified` result (Zero resumed on a connection it has not re-verified) only upserts
 * its rows: it confirms no span and marks no answer, as its state may be stale. A caller whose
 * `onWritten` stands for "the newest rows are known" passes one that does nothing then.
 */
export const submitWrite = (
  write: SyncWriter,
  db: ChatDb,
  scope: string,
  kind: 'latest' | 'older' | 'newer' | 'view' | 'thread',
  rows: readonly unknown[],
  span: ConfirmedSpan | null,
  onWritten: () => void,
  unverified = false,
): void => {
  // Taken now, not when the write runs: a one-shot fetch that started earlier must not overwrite it.
  const receivedAt = Date.now();
  if (!unverified) markAnswered(scope, receivedAt);
  write(kind, async () => {
    const started = Date.now();
    try {
      const r = await persistWindow(db, scope, rows, unverified ? null : span, receivedAt);
      recordEvent('sync-write', Date.now() - started, {
        kind,
        got: rows.length,
        rows: r.written,
        deleted: r.deleted,
      });
    } catch (error) {
      recordEvent('sync-write-failed', 0, { kind });
      console.warn('[chat-local] sync write failed:', error);
      reportDbFailed({ stage: 'sync_write', kind, rows: rows.length }, error);
    }
    onWritten();
  });
};
