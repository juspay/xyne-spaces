import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useConnectionState } from '@rocicorp/zero/react';

import { useAuth } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { adoptPending, decide, dueForCheck } from './sender';
import { fireOutbox } from './send';
import {
  isStoredRow,
  outboxEntries,
  outboxEntry,
  outboxVersion,
  patchOutbox,
  removeOutbox,
  subscribeOutbox,
} from './store';

/** Mount once: sends what the outbox owes the server (Signal's RetryPendingSendsJob). */
export function useOutboxSender(enabled: boolean): void {
  // `useZero()` returns a new proxy every render; it must not be an effect dependency.
  const zero = useZero();
  const zeroRef = useRef(zero);
  zeroRef.current = zero;
  const { user } = useAuth();
  const chatDb = useChatDb();
  const db = enabled && chatDb.status === 'ready' ? chatDb.db : null;
  // Only while Zero serves the signed-in workspace (it can lag a switch).
  const workspaceId =
    user?.workspaceId && zero.context.workspaceId === user.workspaceId ? user.workspaceId : null;
  const version = useSyncExternalStore(subscribeOutbox, outboxVersion);
  const connection = useConnectionState().name;

  useEffect(() => {
    if (!db || !workspaceId) return;
    adoptPending(db, workspaceId).catch(error =>
      console.warn('[chat-outbox] could not adopt pending messages:', error),
    );
  }, [db, workspaceId]);

  const due = useMemo(
    () => (db && workspaceId ? dueForCheck(outboxEntries(db), workspaceId) : []),
    // The outbox version is the signal that entries changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, workspaceId, version],
  );
  const [onServer, details] = useQuery(queries.messagesByIds({ messageIds: due }), {
    enabled: connection === 'connected' && due.length > 0,
  });

  useEffect(() => {
    // Only a connected Zero can send, and only its answer says what the server lacks: offline, the
    // REST fallback can report an empty `complete` for this disabled query.
    if (!db || !workspaceId || connection !== 'connected') return;
    if (details.type !== 'complete' || due.length === 0) return;
    const known = new Set(onServer.map(row => row.messageId));
    // Re-read: an entry may have been sent, retried or deleted since this answer was asked for.
    const still = new Set(dueForCheck(outboxEntries(db), workspaceId));
    for (const messageId of due) {
      const entry = outboxEntry(db, messageId);
      if (!entry || !still.has(messageId)) continue;
      const onServerNow = known.has(messageId);
      const action = decide(entry, onServerNow, onServerNow && isStoredRow(db, entry));
      if (action === 'send') fireOutbox(zeroRef.current, db, messageId);
      else if (action === 'accept') patchOutbox(db, messageId, { state: 'accepted' });
      else if (action === 'forget') removeOutbox(db, messageId);
    }
  }, [db, workspaceId, connection, details.type, onServer, due]);
}
