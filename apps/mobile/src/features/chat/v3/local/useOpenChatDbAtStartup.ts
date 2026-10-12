import { useEffect } from 'react';
import { useAuth } from '@/src/contexts/AuthContext';
import { closeChatDb, ensureChatDb } from './chatDb';
import { isChatLocalEnabled } from './flag';

/** Opens the local chat database from the cached session; closes on logout or owner change. */
export function useOpenChatDbAtStartup(chatV3On: boolean): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!chatV3On || !userId || !workspaceId || !isChatLocalEnabled()) return;
    void ensureChatDb({ userId, workspaceId }).catch(() => undefined);
    return closeChatDb;
  }, [chatV3On, userId, workspaceId]);
}
