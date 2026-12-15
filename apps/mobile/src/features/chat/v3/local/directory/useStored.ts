import { useCallback, useSyncExternalStore } from 'react';

import { currentChatDb, openChatDbOf, subscribeChatDb } from '../chatDb';
import type { ChatDb } from '../db/open';
import { opsVersion, subscribeOps } from '../ops/store';
import { outboxVersion, subscribeOutbox } from '../outbox/store';
import { subscribeDirectory, type DirectoryTable } from './store';

/**
 * The React side of the stored lists, shared by every surface: the database to read, version-keyed
 * reads, and pending ops. Each subscribes to nothing while off, so a surface with Chat V3 off does
 * no extra work.
 */

const noUnsubscribe = (): void => undefined;
const noSubscribe = (): (() => void) => noUnsubscribe;
const noOps = (): number => 0;

/** The open database while `enabled`; re-renders when it opens or closes. No subscription while off. */
export const useCurrentDb = (enabled: boolean): ChatDb | null =>
  useSyncExternalStore(enabled ? subscribeChatDb : noSubscribe, () =>
    enabled ? currentChatDb() : null,
  );

/**
 * The owner's open database while `enabled` (null before it opens); re-renders when it opens or
 * closes. Subscribes to nothing while off.
 */
export function useOwnerDb(
  enabled: boolean,
  userId: string | undefined,
  workspaceId: string | null | undefined,
): ChatDb | null {
  const owner = enabled && userId && workspaceId ? { userId, workspaceId } : null;
  return useSyncExternalStore(owner ? subscribeChatDb : noSubscribe, () =>
    owner ? openChatDbOf(owner) : null,
  );
}

/**
 * A stored read of `tables` (`read` keeps its value until one of them is written); `empty`
 * without a database, and then it subscribes to nothing.
 */
export function useStoredRead<T>(
  db: ChatDb | null,
  tables: readonly DirectoryTable[],
  read: (db: ChatDb) => T,
  empty: T,
): T {
  const key = tables.join(',');
  const subscribe = useCallback(
    (l: () => void) => {
      if (!db) return noUnsubscribe;
      const offs = key.split(',').map(t => subscribeDirectory(t as DirectoryTable, l));
      return (): void => offs.forEach(off => off());
    },
    [db, key],
  );
  return useSyncExternalStore(subscribe, () => (db ? read(db) : empty));
}

/** Changes whenever my pending ops do; 0 (and no subscription) while off. */
export const useOpsVersion = (enabled: boolean): number =>
  useSyncExternalStore(enabled ? subscribeOps : noSubscribe, enabled ? opsVersion : noOps);

/** Changes whenever my unsent messages do; 0 (and no subscription) while off. */
export const useOutboxVersion = (enabled: boolean): number =>
  useSyncExternalStore(enabled ? subscribeOutbox : noSubscribe, enabled ? outboxVersion : noOps);
