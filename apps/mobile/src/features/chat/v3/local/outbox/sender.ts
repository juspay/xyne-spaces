import { getAllPending, getCurrentSessionId, removePending } from '@xyne/shared/messages';

import type { ChatDb } from '../db/open';
import { RUN_ID } from './send';
import { isCommitted, outboxEntry, putOutbox, type OutboxEntry } from './store';

/**
 * Entries to check against the server: never handed to Zero (`queued`); handed to Zero by an
 * earlier run that may have ended before the server got it (`sending`); or accepted by an earlier
 * run whose stored row never arrived (`accepted`, perhaps deleted since). A message the server
 * has must not be sent again: the insert would fail on the existing row and show a delivered
 * message as failed. This run's accepted entries are left alone: the server's copy may not be
 * readable yet.
 */
export const dueForCheck = (entries: readonly OutboxEntry[], workspaceId: string): string[] =>
  entries
    .filter(
      e =>
        e.workspaceId === workspaceId &&
        isCommitted(e.messageId) &&
        (e.state === 'queued' ||
          ((e.state === 'sending' || e.state === 'accepted') && e.runId !== RUN_ID)),
    )
    .map(e => e.messageId);

/**
 * What the server's answer means for a due entry. `stored`: its server copy is already stored
 * here (it arrived while the entry was outside the synced window), so the entry is done.
 * `held`: the only row is Zero's own unsent copy (`isSent` false), so Zero still holds the
 * mutation and may yet deliver it or have it rejected; the entry is left for a later check.
 */
export const decide = (
  entry: OutboxEntry,
  onServer: boolean | 'held',
  stored = false,
): 'send' | 'accept' | 'forget' | 'keep' => {
  if (onServer === 'held') return 'keep';
  if (onServer && stored) return 'forget';
  if (entry.state === 'accepted') return onServer ? 'keep' : 'forget';
  return onServer ? 'accept' : 'send';
};

/**
 * Moves into the outbox the messages shared's pending store holds from earlier runs: messages
 * sent before the outbox existed, and write-ahead records left by a crash. This run's records
 * belong to sends still in progress and are left alone.
 */
export async function adoptPending(db: ChatDb, workspaceId: string): Promise<void> {
  for (const p of getAllPending()) {
    if (p.sessionId === getCurrentSessionId() || p.workspaceId !== workspaceId) continue;
    if (!outboxEntry(db, p.messageId)) {
      // Whether an earlier send reached the server is checked before anything is sent.
      await putOutbox(db, { ...p, state: p.mutatorAppError ? 'failed' : 'queued', runId: '' });
    }
    removePending(p.messageId);
  }
}
