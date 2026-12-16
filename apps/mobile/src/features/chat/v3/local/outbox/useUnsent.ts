import { useMemo, useSyncExternalStore } from 'react';
import {
  getStatus,
  removePending,
  usePendingByMessageId,
  type PendingMessage,
  type PendingStatus,
} from '@xyne/shared/messages';

import { retryPendingMessageFromV2 } from '@/src/features/chat/v2/pendingRetryTelemetry';
import { useZero } from '@/src/hooks/useZero';
import type { ChatPendingRetrySurface } from '@/src/observability/logging/events';

import { useChatDb } from '../chatDb';
import type { ChatDb } from '../db/open';
import { discardOutbox, retryOutbox } from './send';
import {
  outboxEntry,
  outboxForScope,
  outboxVersion,
  subscribeOutbox,
  type OutboxEntry,
} from './store';

export type Unsent = {
  /** 'connecting': waiting to be sent; 'failed': rejected; null: on its way. */
  status: PendingStatus | null;
  canDelete: boolean;
  /** `surface` is where the retry was tapped; by default the message's own row. */
  retry: (surface?: ChatPendingRetrySurface) => void;
  discard: () => void;
};

const rowSurfaceOf = (message: PendingMessage): ChatPendingRetrySurface =>
  message.kind === 'thread' ? 'thread_message_row' : 'conversation_message_row';

const useOutboxDb = (): { db: ChatDb | null; version: number } => {
  const state = useChatDb();
  const version = useSyncExternalStore(subscribeOutbox, outboxVersion);
  return { db: state.status === 'ready' ? state.db : null, version };
};

/** A scope's unsent messages, oldest first. */
export function useOutboxForScope(scope: string): readonly OutboxEntry[] {
  const { db, version } = useOutboxDb();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals a change
  return useMemo(() => (db ? outboxForScope(db, scope) : []), [db, scope, version]);
}

/**
 * The unsent state of one message, from the outbox, or from shared's pending store for a
 * message sent while the outbox could not store it.
 */
export function useUnsentMessage(messageId: string): Unsent | null {
  const zero = useZero();
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const shared: PendingMessage | null = usePendingByMessageId(messageId);
  // Subscribed to this entry alone (a patch replaces it), so other sends never re-render the row.
  const entry = useSyncExternalStore(subscribeOutbox, () =>
    db && messageId ? outboxEntry(db, messageId) : null,
  );
  if (db && entry) {
    return {
      status: entry.state === 'queued' ? 'connecting' : entry.state === 'failed' ? 'failed' : null,
      canDelete: entry.state === 'queued' || entry.state === 'failed',
      retry: surface => retryOutbox(zero, db, messageId, surface ?? rowSurfaceOf(entry)),
      discard: () => discardOutbox(db, messageId),
    };
  }
  if (shared) {
    return {
      status: getStatus(shared),
      canDelete: !shared.mutatorFired || shared.mutatorAppError,
      retry: surface => retryPendingMessageFromV2(zero, shared, surface ?? rowSurfaceOf(shared)),
      discard: () => removePending(messageId),
    };
  }
  return null;
}
