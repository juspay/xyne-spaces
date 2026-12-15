import { useCallback } from 'react';

import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import type { ChatDb } from '@/src/features/chat/v3/local/db/open';
import {
  markActivitiesReadLocal,
  markActivityReadLocal,
} from '@/src/features/chat/v3/local/directory/useActivities';
import type { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';

import type { ActivityTab } from '../domain/activityTypes';
import { markTabAsRead } from './markTabAsRead';

type Zero = ReturnType<typeof useZero>;

/**
 * Chat V3 (read once per mount): the database a mark-as-read goes through as a queued op, shown
 * at once and sent when connected, after a restart too. Null with V3 off or no database open.
 */
export function useActivityReadDb(): () => ChatDb | null {
  const isV3 = useChatV3OnMount();
  return useCallback(() => (isV3 ? currentChatDb() : null), [isV3]);
}

/** Marks one activity read: through Zero, or with `db` (Chat V3) as a queued op. */
export function markActivityAsRead(zero: Zero, activityId: string, db: ChatDb | null): void {
  if (db) markActivityReadLocal(db, activityId);
  else void zero.mutate(mutators.activities.markAsRead({ activityId }));
}

/** `markTabAsRead`, with `db` (Chat V3) as queued ops. */
export function markTabAsReadVia(zero: Zero, tab: ActivityTab, db: ChatDb | null): void {
  markTabAsRead(
    zero,
    tab,
    db ? (filter, at): void => markActivitiesReadLocal(db, filter, at) : null,
  );
}
