import { useEffect } from 'react';
import { useAuth } from '@/src/contexts/AuthContext';
import { mmkvStorageAdapter } from '@/src/services/mmkvStorageAdapter';
import { chatDbRetryIn, closeChatDb, ensureChatDb, useChatDb } from './chatDb';

/** Opens the local chat database from the cached session; closes on logout or owner change. */
export function useOpenChatDbAtStartup(chatV3On: boolean): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!chatV3On || !userId || !workspaceId) return;
    void ensureChatDb({ userId, workspaceId })
      // Messages live in SQLite now; drop the chat windows earlier builds kept in MMKV.
      .then(() => mmkvStorageAdapter.clearChatEntities())
      .catch(() => undefined);
    return closeChatDb;
  }, [chatV3On, userId, workspaceId]);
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
    return () => clearTimeout(timer);
  }, [userId, workspaceId, state]);
}
