import { useEffect } from 'react';
import { useAuth } from '@/src/contexts/AuthContext';
import { closeChatDb, ensureChatDb } from './chatDb';
import { isChatLocalEnabled } from './flag';

/** Opens the local chat database from the cached session; closes on logout or owner change. */
export function useOpenChatDbAtStartup(): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!userId || !workspaceId || !isChatLocalEnabled()) return;
    void ensureChatDb({ userId, workspaceId }).catch(() => undefined);
    return closeChatDb;
  }, [userId, workspaceId]);
}
