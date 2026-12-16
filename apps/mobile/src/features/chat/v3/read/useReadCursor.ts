import { stateMachineActor } from '@xyne/shared/machines';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { v4 as uuidv4 } from 'uuid';

import {
  canMarkChannelAsViewed,
  findZeroDraftForComposer,
} from '@/src/components/input-composer/utils/drafts';
import { getZeroDraftFlushContent } from '@/src/components/input-composer/utils/flushComposerDraft';
import { composerDraftLookupId } from '@/src/features/drafts-sent/drafts-sent-utils';
import { useQuery } from '@/src/hooks/useQuery';
import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { currentChatDb } from '../local/chatDb';
import { journalOp } from '../local/ops/enqueue';
import { mirrorViewed } from '../local/directory/mirror';
import { useLocalChannelUserStatus } from '../local/directory/useDirectory';
import {
  advanceHeldCursor,
  cursorOfChannel,
  flushDecision,
  type HeldCursor,
  type VisibleRow,
} from './readCursor';

const deferredByChannel = new Map<string, { timestamp: number; conversationId: string }>();

const VIEWING_DEBOUNCE_MS = 1_000;

/**
 * Marks the channel read through Zero, with its draft as today. The read position is also recorded
 * until the server has it, so one set offline still reaches it after the app closes.
 */
export const sendViewed = (
  zero: ReturnType<typeof useZero>,
  channelId: string,
  timestamp: number,
  conversationId: string,
  draftMessage: string,
): void => {
  const at = { channelId, timestamp, ...(conversationId ? { conversationId } : {}) };
  journalOp(
    currentChatDb(),
    { kind: 'read', ...at },
    zero.mutate(
      mutators.channel.markChannelAsViewed({ ...at, draftMessageId: uuidv4(), draftMessage }),
    ),
  );
};

// The list and the next open read the channel as read now, not when Zero's write comes back.
export const showChannelRead = (
  channelId: string,
  lastViewedAt: number,
  conversationId: string,
): void => {
  stateMachineActor.send({
    type: 'UPDATE_USER_CHANNEL_STATUS',
    channelId,
    updates: { lastViewedAt, unreadCount: 0 },
  });
  const db = currentChatDb();
  if (!db) {
    return;
  }
  mirrorViewed(db, channelId, {
    lastViewedAt,
    ...(conversationId ? { lastViewedConversationId: conversationId } : {}),
  }).catch(() => undefined); // The server's row follows.
};

/**
 * Never-dropped channel read cursor. Leave, background, and tail-viewing flushes.
 */
export const useReadCursor = (
  channelId: string,
): {
  onBeforeMarkUnread: () => void;
  onMarkUnreadFailure: () => void;
  noteVisible: (row: VisibleRow | null, atEnd: boolean) => void;
} => {
  const zero = useZero();
  const [zeroDrafts] = useQuery(queries.userDrafts());
  // Kept in SQLite by the open chat (`useLocalJoinableChannel`).
  const status = useLocalChannelUserStatus(channelId);
  const cursorRef = useRef<HeldCursor>({ channelId, cursor: null });
  const draftRef = useRef('');
  const statusKnownRef = useRef(false);
  const skipRef = useRef(false);
  const viewingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draft = findZeroDraftForComposer(zeroDrafts ?? [], channelId, undefined)?.content ?? '';
  const statusKnown = canMarkChannelAsViewed(status);
  // Set after commit, not in render: the leave flush of the channel a reused screen is leaving
  // runs before this and must still see that channel's draft and status.
  useEffect(() => {
    draftRef.current = draft;
    statusKnownRef.current = statusKnown;
  });

  const flush = useCallback(
    (reason: 'leave' | 'background' | 'viewing'): void => {
      if (!channelId) {
        return;
      }
      const cursor = cursorOfChannel(cursorRef.current, channelId);
      const decision = flushDecision(
        reason,
        cursor,
        statusKnownRef.current,
        skipRef.current,
        Date.now(),
      );
      if (decision.kind === 'skip') {
        return;
      }
      if (decision.kind === 'defer') {
        deferredByChannel.set(channelId, {
          timestamp: Date.now(),
          conversationId: cursor?.conversationId ?? '',
        });
        return;
      }
      deferredByChannel.delete(channelId);
      sendViewed(
        zero,
        channelId,
        decision.timestamp,
        decision.conversationId,
        getZeroDraftFlushContent(channelId, draftRef.current),
      );
      if (reason === 'leave') {
        showChannelRead(channelId, decision.timestamp, decision.conversationId);
      }
    },
    [channelId, zero],
  );

  const onBeforeMarkUnread = useCallback((): void => {
    skipRef.current = true;
  }, []);
  const onMarkUnreadFailure = useCallback((): void => {
    skipRef.current = false;
  }, []);

  const noteVisible = useCallback(
    (row: VisibleRow | null, atEnd: boolean): void => {
      cursorRef.current = advanceHeldCursor(cursorRef.current, channelId, row, atEnd);
      if (!atEnd || !row) {
        return;
      }
      if (viewingTimer.current) {
        clearTimeout(viewingTimer.current);
      }
      viewingTimer.current = setTimeout((): void => {
        flush('viewing');
      }, VIEWING_DEBOUNCE_MS);
    },
    [channelId, flush],
  );

  useEffect(() => {
    if (!channelId || !statusKnownRef.current) {
      return;
    }
    const deferred = deferredByChannel.get(channelId);
    if (!deferred) {
      return;
    }
    deferredByChannel.delete(channelId);
    if (skipRef.current) {
      return;
    }
    sendViewed(
      zero,
      channelId,
      Math.max(deferred.timestamp, Date.now()),
      deferred.conversationId,
      getZeroDraftFlushContent(channelId, draftRef.current),
    );
  }, [channelId, status, zero]);

  // Like the draft: the previous channel's flush must still be current when its leave cleanup runs.
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });

  useEffect(() => {
    const onAppState = (next: AppStateStatus): void => {
      if (next === 'background' || next === 'inactive') {
        flushRef.current('background');
      }
    };
    const sub = AppState.addEventListener('change', onAppState);
    return (): void => sub.remove();
  }, []);

  useEffect(() => {
    if (!channelId) {
      return;
    }
    return (): void => {
      if (viewingTimer.current) {
        clearTimeout(viewingTimer.current);
      }
      if (skipRef.current) {
        skipRef.current = false;
        return;
      }
      flushRef.current('leave');
    };
  }, [channelId]);

  return { onBeforeMarkUnread, onMarkUnreadFailure, noteVisible };
};

/** v2 `chat-thread`: leaving a thread marks its activities read, with its draft. */
export const useMarkThreadReadOnLeave = (channelId: string, threadId: string | undefined): void => {
  const zero = useZero();
  const [zeroDrafts] = useQuery(queries.userDrafts());
  const draft = findZeroDraftForComposer(zeroDrafts ?? [], channelId, threadId)?.content ?? '';
  const zeroRef = useRef(zero);
  const draftRef = useRef(draft);
  useEffect(() => {
    zeroRef.current = zero;
    draftRef.current = draft;
  });

  useEffect(() => {
    if (!channelId || !threadId) {
      return;
    }
    return (): void => {
      void zeroRef.current.mutate(
        mutators.activities.markThreadActivitiesAsReadV2({
          conversationId: threadId,
          timestamp: Date.now(),
          draftMessageId: uuidv4(),
          draftMessage: getZeroDraftFlushContent(
            composerDraftLookupId(channelId, threadId),
            draftRef.current,
          ),
          participantId: uuidv4(),
        }),
      );
    };
  }, [channelId, threadId]);
};
