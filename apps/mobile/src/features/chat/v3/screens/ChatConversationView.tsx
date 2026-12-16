import { useCallback, useEffect, useRef, type ReactElement } from 'react';
import { Alert, Keyboard, View } from 'react-native';
import { KeyboardController } from 'react-native-keyboard-controller';
import { v4 as uuidv4 } from 'uuid';

import type { ChatInputSendHandler } from '@/src/components/input-composer';
import { CallTranscriptCard } from '@/src/components/chat/call-transcript-card';
import { useZero } from '@/src/hooks/useZero';
import { dismissRegisteredComposerFocus } from '@/src/utils/composerFocusDismissRegistry';
import { buildComposerContentForSend } from '@/src/utils/prepareComposerContentForSend';
import { mutators } from '@/src/zero/mutators';
import { haptics } from '@/src/utils/haptics';

import { awaitKeyboardHidden } from '../composer/awaitKeyboardHidden';
import { currentChatDb } from '../local/chatDb';
import { mutateLocalFirst } from '../local/mutations/localFirst';
import { enqueueOp } from '../local/ops/enqueue';
import { useLocalJoinableChannel, useLocalSelf } from '../local/directory/useDirectory';
import { onSend } from '../composer/onSend';
import { useDmPlaceholder } from '../composer/useDmPlaceholder';
import { ConversationList, type ListEvent, type RowEventKind } from '../list/ConversationList';
import type { OpenIntent } from '../intent/openIntent.types';
import type { ChatMessageRow, ChatRow } from '../model/chatRow.types';
import { TicketActivityGrouping } from '../rows/ticketActivityGrouping';
import { callContentFor } from '../model/callPreview';
import type { ConversationWindow } from '../data/conversationWindow';
import { actionsTargetFor } from '../overlays/actionTarget';
import { ChatOverlays, useChatOverlays } from './ChatOverlays';
import { channelThreadOpen } from './channelThreadOpen';
import type { ChatOpenSession } from './useChatOpen';
import { usePushOnce } from './usePushOnce';

const ROOT = 'flex-1 bg-chat-screen' as const;

// v2 holds the rows still under the actions sheet and the sheets it opens.
const FROZEN_UNDER = new Set(['actions', 'forward', 'remind']);

export function ChatConversationView({
  intent,
  session,
  window,
  rows,
  lateUnreadDivider,
  isTranscript,
  onParentTicketPress,
  onBeforeMarkUnread,
  onMarkUnreadFailure,
  onVisible,
}: {
  intent: OpenIntent;
  session: ChatOpenSession;
  window: ConversationWindow;
  rows: readonly ChatRow[];
  lateUnreadDivider: boolean;
  isTranscript: boolean;
  onParentTicketPress?: () => void;
  onBeforeMarkUnread?: () => void;
  onMarkUnreadFailure?: () => void;
  onVisible?: (row: { conversationId: string; createdAt: number } | null, atEnd: boolean) => void;
}): ReactElement {
  const zero = useZero();
  const self = useLocalSelf();
  const { state, dispatch, ref } = session;
  const { overlays, dispatchOverlays } = useChatOverlays();
  const { shouldShowJoinChannel, channel } = useLocalJoinableChannel(intent.surface.channelId);
  const dmPlaceholder = useDmPlaceholder(channel, self?.id);
  const isThread = intent.surface.kind !== 'channel';
  const channelId = intent.surface.channelId;
  const threadId = intent.surface.kind === 'channel' ? undefined : intent.surface.threadId;
  const firstMessage = rows.find(row => row.type === 'message');
  const call = firstMessage?.type === 'message' ? firstMessage.model.callPreview : null;
  const callThreadMeta =
    isThread && isTranscript && firstMessage?.type === 'message' && call?.callId
      ? { callId: call.callId, callContent: callContentFor(call, firstMessage.model.body) }
      : null;

  useEffect(() => {
    KeyboardController.dismiss();
  }, [intent.intentKey]);

  const handleSend: ChatInputSendHandler = useCallback(
    (payload, restore) => {
      const content = buildComposerContentForSend(payload.text, payload.html);
      const editing = overlays.editing;
      if (editing) {
        if (!content) {
          return;
        }
        dispatchOverlays({ type: 'cancelEdit' });
        const onFail = (): void => {
          dispatchOverlays({ type: 'startEdit', payload: editing });
          restore();
          Alert.alert('Failed to update message', 'Please try again.');
        };
        const db = currentChatDb();
        if (db) {
          enqueueOp(
            db,
            { kind: 'edit', channelId, messageId: editing.messageId, content },
            { onFail },
          );
        } else {
          mutateLocalFirst(
            null,
            null,
            () => zero.mutate(mutators.messages.update({ messageId: editing.messageId, content })),
            { onFail },
          );
        }
        return;
      }
      onSend(
        { zero, ref, createId: uuidv4 },
        {
          text: payload.text,
          content,
          attachments: payload.attachments,
          ...(payload.alsoSendToChannel ? { alsoSendToChannel: true } : {}),
        },
      );
    },
    [channelId, dispatchOverlays, overlays.editing, ref, zero],
  );

  const firstId = rows.find(row => row.type === 'message')?.model.conversationId;
  const longPressPendingRef = useRef(false);
  const pushOnce = usePushOnce();
  const openActions = useCallback(
    (row: ChatMessageRow): void => {
      if (shouldShowJoinChannel) {
        return;
      }
      if (longPressPendingRef.current) {
        return;
      }
      void haptics.longPress();
      const target = actionsTargetFor(row, threadId);
      const keyboardWasVisible = KeyboardController.isVisible();
      if (!keyboardWasVisible) {
        dismissRegisteredComposerFocus();
        dispatchOverlays({ type: 'openActions', target });
        return;
      }
      longPressPendingRef.current = true;
      const keyboardHidden = awaitKeyboardHidden(KeyboardController, { wasVisible: true });
      dismissRegisteredComposerFocus();
      void keyboardHidden.finally(() => {
        longPressPendingRef.current = false;
        dispatchOverlays({ type: 'openActions', target });
      });
    },
    [dispatchOverlays, shouldShowJoinChannel, threadId],
  );

  const onRowEvent = useCallback(
    (kind: RowEventKind, row: ChatMessageRow): void => {
      if (kind === 'press') {
        if (isThread) {
          KeyboardController.dismiss();
          if (
            onParentTicketPress &&
            row.model.conversationId === firstId &&
            row.model.ticketPreview
          ) {
            onParentTicketPress();
          }
          return;
        }
        // v2 channel: a tap while the keyboard is up only dismisses it.
        if (KeyboardController.isVisible()) {
          void KeyboardController.dismiss();
          return;
        }
        pushOnce(channelThreadOpen(row.model, channelId, Date.now()));
        return;
      }
      if (kind === 'longPress') {
        openActions(row);
        return;
      }
      if (kind === 'reactions') {
        const messageId = row.model.messageId;
        if (!messageId) {
          return;
        }
        dismissRegisteredComposerFocus();
        Keyboard.dismiss();
        void KeyboardController.dismiss();
        dispatchOverlays({
          type: 'openReactions',
          target: { messageId, reactionsMd: row.model.reactionPreview?.md ?? null },
        });
        return;
      }
      dispatchOverlays({
        type: 'openProfile',
        target: { userId: row.model.sender.senderId, displayName: row.model.sender.displayName },
      });
    },
    [channelId, dispatchOverlays, firstId, isThread, onParentTicketPress, openActions, pushOnce],
  );

  const onPaginate = useCallback(
    (edge: 'older' | 'newer'): void => {
      if (edge === 'older') {
        window.loadOlder();
        return;
      }
      window.loadNewer();
    },
    [window],
  );

  const onListEvent = useCallback(
    (event: ListEvent): void => {
      if (event.type === 'landingConfirmed') {
        dispatch({ type: 'landingConfirmed', metrics: event.metrics, intentKey: intent.intentKey });
        return;
      }
      if (event.type === 'userTookOwnership') {
        dispatch({ type: 'userTookOwnership', intentKey: intent.intentKey });
        return;
      }
      if (event.type === 'visible') {
        onVisible?.(event.row, event.atEnd);
        return;
      }
      if (event.type === 'openLatest') {
        window.showNewest();
        dispatch({
          type: 'reanchor',
          target: { kind: 'tail' },
          now: Date.now(),
          intentKey: intent.intentKey,
        });
        return;
      }
      window.retry();
      dispatch({ type: 'retry', now: Date.now(), intentKey: intent.intentKey });
    },
    [dispatch, intent.intentKey, onVisible, window],
  );

  const actionsRow =
    overlays.sheet.kind === 'actions' ||
    overlays.sheet.kind === 'forward' ||
    overlays.sheet.kind === 'remind'
      ? overlays.sheet.target.row
      : null;

  return (
    <View className={ROOT}>
      {callThreadMeta ? (
        <View className='flex-1'>
          <CallTranscriptCard
            callId={callThreadMeta.callId}
            callContent={callThreadMeta.callContent}
            isExpand
            fullHeight
          />
        </View>
      ) : (
        <TicketActivityGrouping rows={rows} enabled={isThread}>
          <ConversationList
            surface={intent.surface}
            state={state}
            rows={rows}
            composer={{
              conversationId: channelId,
              onSend: handleSend,
              editingMessage: overlays.editing,
              onCancelEdit: (): void => dispatchOverlays({ type: 'cancelEdit' }),
              ...(threadId ? { threadId } : {}),
              ...(!threadId && dmPlaceholder ? { placeholder: dmPlaceholder } : {}),
              ...(shouldShowJoinChannel
                ? {
                    joinChannel: {
                      channelId,
                      ...(channel?.name ? { channelTitle: channel.name } : {}),
                    },
                  }
                : {}),
            }}
            composesOffline={window.composesOffline === true}
            lateUnreadDivider={lateUnreadDivider}
            onPaginate={onPaginate}
            hasReachedStart={window.hasReachedStart}
            atNewest={window.atNewest}
            onRowEvent={onRowEvent}
            onListEvent={onListEvent}
            frozen={FROZEN_UNDER.has(overlays.sheet.kind)}
          />
        </TicketActivityGrouping>
      )}
      <ChatOverlays
        state={overlays}
        dispatch={dispatchOverlays}
        rows={rows}
        {...(threadId ? { threadId } : {})}
        isThread={isThread}
        currentUserId={self?.id}
        isChannelArchived={channel?.isArchived === true}
        isFirstInThread={Boolean(
          isThread && actionsRow && actionsRow.model.conversationId === firstId,
        )}
        hasTicket={
          intent.surface.kind === 'ticket-thread' || Boolean(actionsRow?.model.ticketPreview)
        }
        {...(onBeforeMarkUnread ? { onBeforeMarkUnread } : {})}
        {...(onMarkUnreadFailure ? { onMarkUnreadFailure } : {})}
      />
    </View>
  );
}
