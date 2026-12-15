import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useAuth } from '@/src/contexts/AuthContext';
import { mmkvStorageAdapter } from '@/src/services/mmkvStorageAdapter';
import {
  chatDbExists,
  chatDbRetryIn,
  closeChatDb,
  currentChatDb,
  ensureChatDb,
  useChatDb,
} from './chatDb';
import type { ChatDb } from './db/open';
import { opsVersion, pendingOps, subscribeOps } from './ops/store';
import { hasUnsentMessages, outboxVersion, subscribeOutbox } from './outbox/store';

const hasUnsent = (db: ChatDb, workspaceId: string): boolean =>
  hasUnsentMessages(db, workspaceId) || pendingOps(db).length > 0;

/**
 * Opens the local chat database from the cached session; closes on logout or owner change.
 * With Chat V3 off, the database stays open (or a database left on the device is opened, after
 * startup) until the messages, edits and reactions V3 left unsent are sent: the outbox and ops
 * senders keep running for them. Then it is closed, once. A chat screen still pinned to V3 may
 * open it again; that one is left open, as before.
 */
export function useOpenChatDbAtStartup(chatV3On: boolean, afterStartup = true): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const outbox = useSyncExternalStore(subscribeOutbox, outboxVersion);
  const ops = useSyncExternalStore(subscribeOps, opsVersion);
  const unsent = useMemo(
    () => !!db && !!workspaceId && hasUnsent(db, workspaceId),
    // The versions are the signal that the outbox or the ops changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, workspaceId, outbox, ops],
  );
  // With Chat V3 off: true while this hook holds the database for V3's unsent work.
  const draining = useRef(false);
  const on = useRef(chatV3On);

  useEffect(() => {
    if (!userId || !workspaceId) return;
    const owner = { userId, workspaceId };
    if (chatV3On) {
      void ensureChatDb(owner)
        // Messages live in SQLite now; drop the chat windows earlier builds kept in MMKV.
        .then(() => mmkvStorageAdapter.clearChatEntities())
        .catch(() => undefined);
    } else if (afterStartup && chatDbExists(owner)) {
      // Opening reads the keychain and the file: not on the startup path.
      draining.current = true;
      void ensureChatDb(owner).catch(() => undefined);
    }
  }, [chatV3On, afterStartup, userId, workspaceId]);

  // A failed open (the keychain not ready after a reboot) is tried again, as a chat screen would.
  useEffect(() => {
    if (chatV3On || !draining.current || state.status !== 'error' || !userId || !workspaceId) {
      return undefined;
    }
    const owner = { userId, workspaceId };
    const timer = setTimeout(
      () => void ensureChatDb(owner).catch(() => undefined),
      chatDbRetryIn() ?? 0,
    );
    return (): void => clearTimeout(timer);
  }, [chatV3On, state, userId, workspaceId]);

  useEffect(() => {
    const switchedOff = on.current && !chatV3On;
    on.current = chatV3On;
    if (chatV3On) {
      draining.current = false;
      return;
    }
    if (switchedOff) draining.current = true;
    // `db` may be the previous owner's, closed in this commit: the new one is not open yet.
    if (!draining.current || !db || db !== currentChatDb() || unsent || !workspaceId) return;
    draining.current = false;
    // After the writes already queued (the state of what was sent last), unless work came back.
    void db
      .write(async () => undefined)
      .catch(() => undefined)
      .then(() => {
        if (!on.current && currentChatDb() === db && !hasUnsent(db, workspaceId)) closeChatDb();
      });
  }, [chatV3On, db, unsent, workspaceId]);

  useEffect(() => closeChatDb, [userId, workspaceId]);
}

/**
 * Chat screens open the database themselves when it is not open yet: Chat V3
 * can be switched on mid-session, after the startup hook already ran. A failed open is tried
 * again once its backoff has passed.
 */
export function useEnsureChatDb(): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  const state = useChatDb();
  useEffect(() => {
    if (!userId || !workspaceId) return;
    const open = (): void => void ensureChatDb({ userId, workspaceId }).catch(() => undefined);
    if (state.status !== 'error') {
      open();
      return;
    }
    const timer = setTimeout(open, chatDbRetryIn() ?? 0);
    return (): void => clearTimeout(timer);
  }, [userId, workspaceId, state]);
}
