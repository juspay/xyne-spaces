import { memo, useCallback, type ReactElement } from 'react';
import { View } from 'react-native';
import { getStatus, usePendingByMessageId } from '@xyne/shared/messages';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import type { ThreadMessageRowProps } from '@/src/features/chat/v2/components/chat/chat-renderers';
import { useInitialMessageFacts } from '@/src/features/chat/v2/components/chat/chat-message-list-row';

import { useIsContinuation, useRowFlow } from '../hooks/use-row-flow';
import { useFlatHoldCopy } from '../hooks/use-flat-hold-copy';
import { useNowWords } from '../hooks/use-now';
import { THREAD_LIST_INSET } from '../constants/conversation';
import { threadDayWords } from '../model/day-sections';
import { isRestyledRow, isUnreadableMessage } from '../model/row-policy';
import { FlatMessage, type FlatMessageContentProps } from './flat-message';
import { RepliesRule } from './row-dividers';

/**
 * A message inside the thread screen, laid out as Slack's: the root, then a
 * centred "N replies" rule, then the replies, every one with its face beside
 * its name and time and its words under the name, all sat closer than in the
 * conversation. Every message carries its own day in its time, so the thread
 * draws no date rows. Rows the flat layout skips are the classic thread's own
 * row, handed over whole.
 */
export const ThreadMessageRow = memo(function ThreadMessageRow(
  props: ThreadMessageRowProps,
): ReactElement {
  const {
    messageId,
    paintRow,
    conversation,
    currentUser,
    channelType,
    isContentExpanded,
    renderClassic,
    showRichContent,
    allowMediaHydration,
    allowInlineEmojiHydration,
    hydrateInlineEmoji,
    onContentExpanded,
    onPress,
    onLongPress,
    onTicketPress,
    previousPaint,
    previousConversation,
    isEditing = false,
    threadRoot,
  } = props;
  const { plan, isClassicFlow } = useRowFlow(useInitialMessageFacts(conversation));
  // Read once here and handed down, so the message's parts never subscribe themselves.
  const pending = usePendingByMessageId(paintRow.messageId ?? '');
  const isContinuation = useIsContinuation(previousPaint, previousConversation, paintRow, {
    stripEndsBlock: false,
    showsSendStatus: pending !== null && getStatus(pending) !== null,
  });

  // "Wednesday at 6:45 pm": the day words follow the clock, so "Today" rolls over in place;
  // the held copy carries them too, so it reads as the row does.
  const createdAt = paintRow.createdAt;
  const dayWords = useCallback((nowMs: number) => threadDayWords(createdAt, nowMs), [createdAt]);
  const dayLabel = useNowWords(dayWords);

  const flatProps: FlatMessageContentProps = {
    paintRow,
    conversation,
    currentUser,
    channelType,
    isContentExpanded,
    onContentExpanded,
    isRich: showRichContent,
    allowMediaHydration,
    allowInlineEmojiHydration,
    hydrateInlineEmoji,
    isContinuation,
    plan,
    pending,
    isDense: true,
    ...(dayLabel ? { dayLabel } : {}),
  };
  const { rowRef, registerHold } = useFlatHoldCopy(flatProps);
  // The press handler follows the thread's pending map, so it changes as sends
  // settle; read the handlers through a ref so the memoized message underneath
  // keeps its props and skips the render.
  const handlers = useLatestRef({ onPress, onLongPress, onTicketPress });
  const handlePress = useCallback(
    (): void => handlers.current.onPress(messageId),
    [handlers, messageId],
  );
  const handleTicketPress = useCallback((): void => handlers.current.onTicketPress?.(), [handlers]);
  const holdMessageId = paintRow.messageId;
  const handleHold = useCallback((): void => {
    registerHold(holdMessageId);
    handlers.current.onLongPress?.(messageId);
  }, [handlers, holdMessageId, messageId, registerHold]);

  // The root's reply count goes under it whichever row draws it.
  const repliesRule =
    threadRoot && threadRoot.replyCount > 0 ? (
      <View style={OUTSET_STYLE}>
        <RepliesRule replyCount={threadRoot.replyCount} />
      </View>
    ) : null;

  const isUnreadable = isUnreadableMessage(conversation.initial_message_md);
  if (isUnreadable || !isRestyledRow(paintRow, { isFlowJson: isClassicFlow })) {
    return (
      <>
        {isUnreadable ? <View /> : renderClassic(props)}
        {repliesRule}
      </>
    );
  }

  return (
    <>
      {/* A message open in the composer for editing is tinted, so it is clear which one changes. */}
      <View className={isEditing ? 'bg-spaces-info-soft' : ''} style={OUTSET_STYLE}>
        <FlatMessage
          {...flatProps}
          rowRef={rowRef}
          onPress={handlePress}
          onLongPress={onLongPress ? handleHold : undefined}
          onTicketPress={onTicketPress ? handleTicketPress : undefined}
        />
      </View>
      {repliesRule}
    </>
  );
});

/** The thread list insets its rows by 12; the flat parts carry their own padding. */
const OUTSET_STYLE = { marginHorizontal: -THREAD_LIST_INSET };
