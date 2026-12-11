import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useConnectionState } from '@rocicorp/zero/react';

import { useAuth } from '@/src/contexts/AuthContext';
import { currentRowsOf, useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { adoptPending, decide, dueForCheck } from './sender';
import { fireOutbox } from './send';
import {
  hasUnsentMessages,
  isStoredRow,
  outboxEntries,
  outboxEntry,
  outboxVersion,
  patchOutbox,
  removeOutbox,
  subscribeOutbox,
} from './store';

/**
 * Mount once: sends what the outbox owes the server (Signal's RetryPendingSendsJob). With Chat V3
 * off it still sends the messages V3 left unsent, while the database is open, until none is left.
 */
export function useOutboxSender(enabled: boolean): void {
  // `useZero()` returns a new proxy every render; it must not be an effect dependency.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const { user } = useAuth();
  const chatDb = useChatDb();
  const version = useSyncExternalStore(subscribeOutbox, outboxVersion);
  const open = chatDb.status === 'ready' ? chatDb.db : null;
  const db = open && (enabled || hasUnsentMessages(open, user?.workspaceId ?? '')) ? open : null;
  // Only while Zero serves the signed-in workspace (it can lag a switch).
  const workspaceId =
    user?.workspaceId && zero.context.workspaceId === user.workspaceId ? user.workspaceId : null;
  const connection = useConnectionState().name;

  useEffect(() => {
    // Only with Chat V3 on: with it off, shared's pending store holds Chat V2's own sends.
    if (!enabled || !db || !workspaceId) return;
    adoptPending(db, workspaceId).catch(error =>
      console.warn('[chat-outbox] could not adopt pending messages:', error),
    );
  }, [enabled, db, workspaceId]);

  const due = useMemo(
    () => (db && workspaceId ? dueForCheck(outboxEntries(db), workspaceId) : []),
    // The outbox version is the signal that entries changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, workspaceId, version],
  );
  const result = useQuery(queries.messagesByIds({ messageIds: due }), {
    enabled: connection === 'connected' && due.length > 0,
  });
  const [, details] = result;
  // Not an earlier snapshot (of other ids) shown while a row decrypts: a sent message would
  // look absent and be sent again. Only ids and `isSent` are read, never a decrypted field.
  const onServer = currentRowsOf(result);

  useEffect(() => {
    // Only a connected Zero can send, and only its answer says what the server lacks: offline, the
    // REST fallback can report an empty `complete` for this disabled query.
    if (!db || !workspaceId || connection !== 'connected') return;
    if (details.type !== 'complete' || due.length === 0) return;
    // Only the server's row is sent (`isSent`, as shared's pending queue reads it); Zero's own
    // copy of a mutation it still holds is not.
    const known = new Set(onServer.filter(row => row.isSent).map(row => row.messageId));
    const held = new Set(onServer.filter(row => !row.isSent).map(row => row.messageId));
    // Re-read: an entry may have been sent, retried or deleted since this answer was asked for.
    const still = new Set(dueForCheck(outboxEntries(db), workspaceId));
    for (const messageId of due) {
      const entry = outboxEntry(db, messageId);
      if (!entry || !still.has(messageId)) continue;
      const onServerNow = known.has(messageId) || (held.has(messageId) ? 'held' : false);
      const action = decide(entry, onServerNow, onServerNow === true && isStoredRow(db, entry));
      if (action === 'send') fireOutbox(zeroRef.current, db, messageId);
      else if (action === 'accept') patchOutbox(db, messageId, { state: 'accepted' });
      else if (action === 'forget') removeOutbox(db, messageId);
    }
  }, [db, workspaceId, connection, details.type, onServer, due]);
}
