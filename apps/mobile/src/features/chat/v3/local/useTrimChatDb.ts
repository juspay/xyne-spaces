import { useEffect } from 'react';
import { useAuth } from '@/src/contexts/AuthContext';
import { chatDbFor } from './chatDb';
import { recordEvent } from './perf/timeline';
import { isScopeOpen } from './scope';
import { fileBytes, trimChatDb, TrimInterrupted } from './trim';

// Late enough to stay off the startup path and the first chat open.
const DELAY_MS = 30_000;

/** Once per start: keeps the stored chats within the limits (see `trim.ts`). */
export function useTrimChatDb(enabled: boolean): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!enabled || !userId || !workspaceId) return;
    const timer = setTimeout(() => {
      void (async (): Promise<void> => {
        const db = await chatDbFor({ userId, workspaceId })?.catch(() => null);
        if (!db) return;
        const started = Date.now();
        const before = fileBytes(db);
        const { scopes, rows } = await trimChatDb(db, isScopeOpen);
        recordEvent('db-trim', Date.now() - started, {
          scopes,
          rows,
          before,
          after: fileBytes(db),
        });
      })().catch(error =>
        recordEvent('db-trim-failed', 0, {
          reason: error instanceof TrimInterrupted ? 'chat-opened' : 'error',
        }),
      );
    }, DELAY_MS);
    return (): void => clearTimeout(timer);
  }, [enabled, userId, workspaceId]);
}
