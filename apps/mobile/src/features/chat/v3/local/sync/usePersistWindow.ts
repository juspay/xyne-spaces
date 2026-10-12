import { useEffect, useRef } from 'react';
import type { ConversationRef } from '@xyne/shared/messages';

import type { ConversationWindow } from '../../data/normalizeConversationWindow';
import { useChatDb } from '../chatDb';
import { recordEvent } from '../perf/timeline';
import { scopeKey } from '../scope';
import { persistWindow } from './persistWindow';

/** Mirrors the screen's window into SQLite; no-op while the database is not open. */
export function usePersistWindow(ref: ConversationRef, win: ConversationWindow): void {
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const scope = scopeKey(ref);
  const latest = useRef(win);
  latest.current = win;
  const running = useRef(false);
  const again = useRef(false);

  useEffect(() => {
    if (!db) return;
    const run = async (): Promise<void> => {
      if (running.current) {
        again.current = true; // coalesce: one more run with the newest window
        return;
      }
      running.current = true;
      do {
        again.current = false;
        const start = Date.now();
        try {
          // Upsert only: a channel window merges pages with unloaded gaps between them, and a
          // thread window reports "complete" once it has any rows, so neither proves a span.
          const r = await persistWindow(db, scope, latest.current.conversations, {
            complete: false,
            reachedStart: false,
          });
          recordEvent('persist', Date.now() - start, {
            scope: ref.kind,
            rows: r.written,
            skipped: r.skipped,
          });
        } catch (error) {
          recordEvent('persist-failed', 0, { scope: ref.kind });
          console.warn('[chat-local] persist failed:', error);
        }
      } while (again.current);
      running.current = false;
    };
    void run();
  }, [db, scope, ref.kind, win.conversations]);
}
