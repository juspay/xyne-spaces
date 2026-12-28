import {
  createContext,
  memo,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Pressable,
  type PressableStateCallbackType,
  type StyleProp,
  View,
  type ViewStyle,
} from 'react-native';
import { ChannelScopeType, MessageType, type User } from '@xyne/shared';
import {
  getStatus,
  usePendingByMessageId,
  usePendingStatusByMessageId,
  type PendingMessage,
  type PendingStatus,
} from '@xyne/shared/messages';
import { parseInitialMessageMdCached } from '@/src/features/chat/v2/paint/initialMessageCache';

import { MessageHighlight } from '@/src/components/chat/message-highlight';
import { haptics } from '@/src/utils/haptics';
import { ChatRowEntrance } from '@/src/features/chat/v2/components/chat/chat-row-entrance';
import type { ChatTargetHighlightProps } from '@/src/features/chat/v2/components/chat/chat-renderers';
import { ChatPaintRowLite } from '@/src/features/chat/v2/components/chat/chat-paint-row-lite';
import { MessageRow } from '@/src/features/chat/v2/components/chat/message-row';
import {
  ChatComposer,
  type ConversationItem,
} from '@/src/features/chat/v2/components/conversation-composer';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';
import { useZero } from '@/src/hooks/useZero';
import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import { isFlowJsonHtml } from '@/src/utils/flowJsonMarkdown';
import { shouldKeepChatPaintPreview } from '@/src/features/chat/v2/components/chat/chat-paint-preview-policy';
import { retryPendingMessageFromV2 } from '@/src/features/chat/v2/pendingRetryTelemetry';

export type ChatMessageRow = { type: 'message'; id: string; paint: ChatPaintRow };

type RowPresentation = {
  rich: boolean;
  media: boolean;
  expanded: boolean;
};

export type RowPresentationStore = {
  clear: () => void;
  getSnapshot: (conversationId: string) => RowPresentation;
  expand: (conversationId: string) => boolean;
  promoteRich: (conversationId: string) => boolean;
  promoteMedia: (conversationId: string) => boolean;
  subscribe: (conversationId: string, listener: () => void) => () => void;
};

const EMPTY_ROW_PRESENTATION: RowPresentation = {
  rich: false,
  media: false,
  expanded: false,
};

const PAINT_PRESSABLE_PRESSED_STYLE: ViewStyle = { opacity: 0.7 };

const getPaintPressableStyle = ({ pressed }: PressableStateCallbackType): StyleProp<ViewStyle> =>
  pressed ? PAINT_PRESSABLE_PRESSED_STYLE : null;

type InitialMessageSummary = ReturnType<typeof parseInitialMessageMdCached>;

const hasSpecialSystemMessageUi = (summary: InitialMessageSummary): boolean => {
  if (!summary?.metadata) return false;

  try {
    const metadata = JSON.parse(summary.metadata) as Record<string, unknown>;
    return (
      metadata['isCallMessage'] === true || metadata['messageSubtype'] === 'user_not_in_channel'
    );
  } catch {
    return false;
  }
};

export const hasHydratableMedia = (row: ChatPaintRow): boolean => {
  const media = row.mediaPlaceholder;
  return (
    !!media && media.attachmentCount > 0 && media.mediaKind !== 'none' && media.mediaKind !== 'file'
  );
};

export const createRowPresentationStore = (): RowPresentationStore => {
  const snapshots = new Map<string, RowPresentation>();
  const listenersById = new Map<string, Set<() => void>>();

  const notify = (conversationId: string): void => {
    const listeners = listenersById.get(conversationId);
    if (!listeners) return;
    for (const listener of listeners) listener();
  };

  return {
    clear: (): void => {
      const ids = Array.from(snapshots.keys());
      snapshots.clear();
      for (const id of ids) notify(id);
    },
    getSnapshot: (conversationId: string): RowPresentation =>
      snapshots.get(conversationId) ?? EMPTY_ROW_PRESENTATION,
    expand: (conversationId: string): boolean => {
      const previous = snapshots.get(conversationId) ?? EMPTY_ROW_PRESENTATION;
      if (previous.expanded) return false;
      snapshots.set(conversationId, {
        ...previous,
        expanded: true,
      });
      notify(conversationId);
      return true;
    },
    promoteRich: (conversationId: string): boolean => {
      const previous = snapshots.get(conversationId) ?? EMPTY_ROW_PRESENTATION;
      if (previous.rich) return false;
      snapshots.set(conversationId, {
        ...previous,
        rich: true,
      });
      notify(conversationId);
      return true;
    },
    promoteMedia: (conversationId: string): boolean => {
      const previous = snapshots.get(conversationId) ?? EMPTY_ROW_PRESENTATION;
      if (previous.media) return false;
      snapshots.set(conversationId, {
        ...previous,
        media: true,
      });
      notify(conversationId);
      return true;
    },
    subscribe: (conversationId: string, listener: () => void): (() => void) => {
      let listeners = listenersById.get(conversationId);
      if (!listeners) {
        listeners = new Set();
        listenersById.set(conversationId, listeners);
      }
      listeners.add(listener);
      return (): void => {
        listeners?.delete(listener);
        if (listeners?.size === 0) {
          listenersById.delete(conversationId);
        }
      };
    },
  };
};

const useRowPresentation = (store: RowPresentationStore, conversationId: string): RowPresentation =>
  useSyncExternalStore(
    useCallback(listener => store.subscribe(conversationId, listener), [conversationId, store]),
    useCallback(() => store.getSnapshot(conversationId), [conversationId, store]),
    () => EMPTY_ROW_PRESENTATION,
  );

export type ChatMessageListRowProps = {
  item: ChatMessageRow;
  channelType?: ChannelScopeType | undefined;
  targetConversationId?: string | undefined;
  animateEntrance?: boolean | undefined;
  currentUser: User | undefined;
  conversation: ConversationItem | undefined;
  presentationStore: RowPresentationStore;
  handleTargetRowReady: (rowId: string) => void;
  isRichRenderingEnabled: boolean;
  onRowContentExpanded: (conversationId: string) => void;
  onMessageLongPress: (conversation: ConversationItem) => void;
  onMessagePress: (conversation: ConversationItem, paintRow: ChatPaintRow) => void;
};

/** What kind of message the conversation's first message is. */
export const useInitialMessageFacts = (
  conversation: ConversationItem | undefined,
): {
  initialMessageSummary: InitialMessageSummary;
  isForwardedMessage: boolean;
  isFlowJsonMessage: boolean;
} => {
  const initialMessageSummary = parseInitialMessageMdCached(conversation?.initial_message_md);
  const isForwardedMessage = initialMessageSummary?.msgType === MessageType.FORWARDED;
  const isFlowJsonMessage = isFlowJsonHtml(initialMessageSummary?.content ?? '');
  return { initialMessageSummary, isForwardedMessage, isFlowJsonMessage };
};

type ChatMessageRowStateArgs = {
  item: ChatMessageRow;
  conversation: ConversationItem | undefined;
  presentationStore: RowPresentationStore;
  isRichRenderingEnabled: boolean;
};

/** Presentation, message-kind facts and the lite-to-rich decision for one row. */
export const useChatMessageRowState = ({
  item,
  conversation,
  presentationStore,
  isRichRenderingEnabled,
}: ChatMessageRowStateArgs): {
  presentation: RowPresentation;
  initialMessageSummary: InitialMessageSummary;
  isForwardedMessage: boolean;
  isFlowJsonMessage: boolean;
  showRichShell: boolean;
  allowMediaHydration: boolean;
} => {
  const presentation = useRowPresentation(presentationStore, item.paint.conversationId);
  const { initialMessageSummary, isForwardedMessage, isFlowJsonMessage } =
    useInitialMessageFacts(conversation);
  const shouldKeepPaintPreview = shouldKeepChatPaintPreview({
    isCollapsible: item.paint.collapse.isCollapsible,
    isForwardedMessage,
    isFlowJsonMessage,
    customEmojiCount: item.paint.body?.customEmojiIds.length ?? 0,
    hasMediaPlaceholder: !!item.paint.mediaPlaceholder,
  });
  const showRichShell =
    conversation !== undefined &&
    !shouldKeepPaintPreview &&
    (isFlowJsonMessage || isForwardedMessage || (isRichRenderingEnabled && presentation.rich));
  const allowMediaHydration = showRichShell && (isForwardedMessage || presentation.media);
  return {
    presentation,
    initialMessageSummary,
    isForwardedMessage,
    isFlowJsonMessage,
    showRichShell,
    allowMediaHydration,
  };
};

type ChatMessageRowInteractionsArgs = {
  item: ChatMessageRow;
  conversation: ConversationItem | undefined;
  onMessageLongPress: (conversation: ConversationItem) => void;
  onMessagePress: (conversation: ConversationItem, paintRow: ChatPaintRow) => void;
};

type ChatMessageRowInteractions = {
  handlePress: () => void;
  handleLongPress: () => void;
};

/** Tap, retry and long-press behaviour shared by every message row layout. */
export const useChatMessageRowInteractions = (
  args: ChatMessageRowInteractionsArgs,
): ChatMessageRowInteractions => {
  const pending = usePendingByMessageId(args.item.paint.messageId ?? '');
  const pendingStatus = usePendingStatusByMessageId(args.item.paint.messageId ?? '');
  return useChatMessageRowPressHandlers({ ...args, pending, pendingStatus });
};

/**
 * `useChatMessageRowInteractions` for a row that already read its pending
 * entry, so the row subscribes to the pending store once.
 */
export const useChatMessageRowInteractionsWithPending = (
  args: ChatMessageRowInteractionsArgs & { pending: PendingMessage | null },
): ChatMessageRowInteractions =>
  useChatMessageRowPressHandlers({
    ...args,
    pendingStatus: args.pending ? getStatus(args.pending) : null,
  });

const useChatMessageRowPressHandlers = ({
  item,
  conversation,
  onMessageLongPress,
  onMessagePress,
  pending,
  pendingStatus,
}: ChatMessageRowInteractionsArgs & {
  pending: PendingMessage | null;
  pendingStatus: PendingStatus | null;
}): ChatMessageRowInteractions => {
  // A ref: `useZero()` is a new proxy every render and would churn `handlePress`.
  const zeroRef = useLatestRef(useZero());
  // Only intercept the tap when there's something for the user to act on
  // (clock or failed icon showing). In-flight healthy sends (status === null)
  // fall through to the normal tap → open thread behaviour.
  const hasVisiblePendingStatus = pendingStatus !== null;
  const handlePress = useCallback((): void => {
    if (!conversation) return;
    if (pending && pendingStatus === 'failed') {
      retryPendingMessageFromV2(zeroRef.current, pending, 'conversation_message_row');
      return;
    }
    if (pending && hasVisiblePendingStatus) {
      onMessageLongPress(conversation);
      return;
    }
    onMessagePress(conversation, item.paint);
  }, [
    conversation,
    hasVisiblePendingStatus,
    item.paint,
    onMessageLongPress,
    onMessagePress,
    pending,
    pendingStatus,
    zeroRef,
  ]);

  const handleLongPress = useCallback((): void => {
    if (!conversation) return;
    void haptics.longPress();
    onMessageLongPress(conversation);
  }, [conversation, onMessageLongPress]);

  return { handlePress, handleLongPress };
};

type ChatMessageRowShellProps = {
  rowId: string;
  targetConversationId?: string | undefined;
  animateEntrance?: boolean | undefined;
  handleTargetRowReady: (rowId: string) => void;
  children: ReactNode;
};

/**
 * A list's own highlight for the target row (`ChatRowRenderers.TargetHighlight`);
 * unset, rows keep the fading `MessageHighlight`.
 */
const ChatTargetHighlightContext = createContext<
  ComponentType<ChatTargetHighlightProps> | undefined
>(undefined);
export const ChatTargetHighlightProvider = ChatTargetHighlightContext.Provider;

/** Reports when the deep-link target row has laid out, highlights it, and animates entrance. */
export const ChatMessageRowShell = ({
  rowId,
  targetConversationId,
  animateEntrance = false,
  handleTargetRowReady,
  children,
}: ChatMessageRowShellProps): ReactElement => {
  const TargetHighlight = useContext(ChatTargetHighlightContext) ?? MessageHighlight;
  const handleLayout = useCallback((): void => {
    handleTargetRowReady(rowId);
  }, [handleTargetRowReady, rowId]);
  const isTargetRow = targetConversationId === rowId;
  const rowContent = isTargetRow ? <TargetHighlight enabled>{children}</TargetHighlight> : children;

  return (
    <View {...(isTargetRow ? { onLayout: handleLayout } : {})}>
      {animateEntrance ? <ChatRowEntrance clips={false}>{rowContent}</ChatRowEntrance> : rowContent}
    </View>
  );
};

export const ChatMessageListRow = memo(function ChatMessageListRow({
  item,
  channelType,
  targetConversationId,
  animateEntrance = false,
  currentUser,
  conversation,
  presentationStore,
  handleTargetRowReady,
  isRichRenderingEnabled,
  onRowContentExpanded,
  onMessageLongPress,
  onMessagePress,
}: ChatMessageListRowProps): ReactElement {
  const {
    presentation,
    initialMessageSummary,
    isFlowJsonMessage,
    showRichShell,
    allowMediaHydration,
  } = useChatMessageRowState({ item, conversation, presentationStore, isRichRenderingEnabled });
  const useStableTicketRow = !!item.paint.ticketPreview;
  const useSpecialSystemComposer =
    !item.paint.recordingPreview &&
    item.paint.rowKind === 'SYSTEM' &&
    hasSpecialSystemMessageUi(initialMessageSummary);
  const useStableSystemRow =
    item.paint.rowKind === 'SYSTEM' && !useSpecialSystemComposer && !isFlowJsonMessage;
  const useMessageRow = !!item.paint.recordingPreview || useStableTicketRow || useStableSystemRow;
  const { handlePress, handleLongPress } = useChatMessageRowInteractions({
    item,
    conversation,
    onMessageLongPress,
    onMessagePress,
  });
  const handleLayout = useCallback((): void => {
    handleTargetRowReady(item.id);
  }, [handleTargetRowReady, item.id]);
  const isTargetRow = targetConversationId === item.id;

  const shouldHydrateInlineEmoji =
    isRichRenderingEnabled || (item.paint.body?.customEmojiIds.length ?? 0) > 0;

  const paintRow = (
    <ChatPaintRowLite
      row={item.paint}
      {...(channelType !== undefined ? { channelType } : {})}
      hydrateInlineEmoji={shouldHydrateInlineEmoji}
      isExpanded={presentation.expanded}
      onExpand={onRowContentExpanded}
      isPinned={conversation?.pinned === true}
    />
  );

  const content =
    useSpecialSystemComposer && conversation ? (
      <ChatComposer
        conversation={conversation}
        {...(channelType !== undefined ? { channelType } : {})}
        currentUser={currentUser}
        paintRow={item.paint}
        allowMediaHydration={false}
        allowInlineEmojiHydration={false}
        isContentExpanded={presentation.expanded}
        onContentExpanded={onRowContentExpanded}
      />
    ) : useMessageRow ? (
      <MessageRow
        row={item.paint}
        conversation={conversation}
        fidelity={showRichShell ? 'full' : 'reserved'}
        currentUser={currentUser}
        {...(channelType !== undefined ? { channelType } : {})}
        isExpanded={presentation.expanded}
        onExpand={onRowContentExpanded}
        onLongPress={handleLongPress}
        onPress={handlePress}
      />
    ) : showRichShell && conversation ? (
      <ChatComposer
        conversation={conversation}
        {...(channelType !== undefined ? { channelType } : {})}
        currentUser={currentUser}
        onPress={handlePress}
        onLongPress={handleLongPress}
        paintRow={item.paint}
        allowMediaHydration={allowMediaHydration}
        allowInlineEmojiHydration={showRichShell}
        isContentExpanded={presentation.expanded}
        onContentExpanded={onRowContentExpanded}
      />
    ) : (
      <Pressable
        disabled={conversation === undefined}
        onLongPress={handleLongPress}
        onPress={handlePress}
        style={getPaintPressableStyle}
      >
        {paintRow}
      </Pressable>
    );
  const paddedContent = (
    <View key={item.id} className='px-4 py-1'>
      {content}
    </View>
  );

  const rowContent = isTargetRow ? (
    <MessageHighlight enabled>{paddedContent}</MessageHighlight>
  ) : (
    paddedContent
  );

  return (
    <View {...(isTargetRow ? { onLayout: handleLayout } : {})}>
      {animateEntrance ? <ChatRowEntrance>{rowContent}</ChatRowEntrance> : rowContent}
    </View>
  );
});
