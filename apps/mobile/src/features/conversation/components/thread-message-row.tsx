import { memo, useCallback, type ReactElement } from 'react';
import { View } from 'react-native';
import { getStatus, usePendingByMessageId } from '@xyne/shared/messages';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import type { ThreadMessageRowProps } from '@/src/features/chat/v2/components/chat/chat-renderers';
import { useInitialMessageFacts } from '@/src/features/chat/v2/components/chat/chat-message-list-row';

import { useIsContinuation, useRowFlow } from '../hooks/use-row-flow';
import { useFlatHoldCopy } from '../hooks/use-flat-hold-copy';
import { THREAD_LIST_INSET } from '../constants/room';
import { isRestyledRow, isUnreadableMessage } from '../model/row-policy';
import { FlatMessage, type FlatMessageContentProps } from './flat-message';

/**
 * A message inside the thread screen: root first, replies after, all flat.
 * The thread screen already owns the date rows and the replies divider; this
 * draws only the message. Rows the flat layout skips are the classic thread's
 * own row, handed over whole.
 */
export const ConversationThreadMessageRow = memo(function ConversationThreadMessageRow(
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
  } = props;
  const { plan, isClassicFlow } = useRowFlow(useInitialMessageFacts(conversation));
  // Read once here and handed down, so the message's parts never subscribe themselves.
  const pending = usePendingByMessageId(paintRow.messageId ?? '');
  const isContinuation = useIsContinuation(previousPaint, previousConversation, paintRow, {
    stripEndsBlock: false,
    showsSendStatus: pending !== null && getStatus(pending) !== null,
  });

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

  if (isUnreadableMessage(conversation.initial_message_md)) return <View />;
  if (!isRestyledRow(paintRow, { isFlowJson: isClassicFlow })) return renderClassic(props);

  return (
    // The thread list insets its rows by 12; the flat message carries its own padding.
    // A message open in the composer for editing is tinted, so it is clear which one changes.
    <View
      className={isEditing ? 'bg-spaces-mention-surface' : ''}
      style={{ marginHorizontal: -THREAD_LIST_INSET }}
    >
      <FlatMessage
        {...flatProps}
        rowRef={rowRef}
        onPress={handlePress}
        onLongPress={onLongPress ? handleHold : undefined}
        onTicketPress={onTicketPress ? handleTicketPress : undefined}
      />
    </View>
  );
});
