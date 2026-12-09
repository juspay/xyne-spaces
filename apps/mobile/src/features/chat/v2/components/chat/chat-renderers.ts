import type { ComponentType, ReactElement, ReactNode } from 'react';
import type { ChannelScopeType, User } from '@xyne/shared';

import type { DatePillProps } from '@/src/components/chat/date-pill';
import type { ConversationInputProps } from '@/src/components/input-composer';
import type { ChatComposerScrollToBottomButtonProps } from '@/src/features/chat/v2/components/chat/chat-composer-dock';
import type { ChatMessageListRowProps } from '@/src/features/chat/v2/components/chat/chat-message-list-row';
import type { ConversationItem } from '@/src/features/chat/v2/components/conversation-composer';
import type { MessageActionsViewProps } from '@/src/features/chat/v2/components/message-actions-sheet';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

/**
 * What a custom `MessageRow` receives: the classic row's props, plus the paint
 * and conversation of the row directly above when that is a message. The
 * classic row is never given either.
 */
export type ChatMessageRowRendererProps = ChatMessageListRowProps & {
  previousPaint?: ChatPaintRow | undefined;
  /** The conversation behind `previousPaint`, once hydrated. */
  previousConversation?: ConversationItem | undefined;
  /** The run of rows sharing this row's `groupKey`, when it is in one. */
  run?: ChatMessageRun | undefined;
};

/** Two or more adjacent message rows with the same `groupKey`, top first, and this row's place in them. */
export type ChatMessageRun = {
  members: readonly { paint: ChatPaintRow; conversation: ConversationItem | undefined }[];
  index: number;
};

export type ThreadMessageRowProps = {
  messageId: string;
  paintRow: ChatPaintRow;
  conversation: ConversationItem;
  currentUser: User | undefined;
  channelType?: ChannelScopeType | undefined;
  isContentExpanded: boolean;
  /**
   * Draws what the classic thread draws for this message, with its full gating
   * and handlers. A renderer calls it with its own props for rows it does not
   * restyle, so the classic row is built only when shown. Stable across rows.
   */
  renderClassic: (props: ThreadMessageRowProps) => ReactElement;
  /** The classic row joins ticket activity above and below it. */
  isPreviousTicketActivity: boolean;
  isNextTicketActivity: boolean;
  /** True once the classic thread would draw the rich composer instead of the paint row. */
  showRichContent: boolean;
  allowMediaHydration: boolean;
  allowInlineEmojiHydration: boolean;
  /** Inline emoji hydration for the paint row, used while `showRichContent` is false. */
  hydrateInlineEmoji: boolean;
  onContentExpanded: (conversationId: string) => void;
  /** Handlers take the message id so they stay stable across rows and renders. */
  onPress: (messageId: string) => void;
  onLongPress?: ((messageId: string) => void) | undefined;
  /** Opens the parent ticket from its card, as the classic thread's ticket card does; only on that row. */
  onTicketPress?: (() => void) | undefined;
  /** The message directly above in the thread, when the row may join its block. */
  previousPaint?: ChatPaintRow | undefined;
  /** The conversation behind `previousPaint`. */
  previousConversation?: ConversationItem | undefined;
  /** This message is open in the composer for editing. */
  isEditing?: boolean | undefined;
};

export type ChatRowRenderers = {
  /** Replaces ChatMessageListRow in ChatList. */
  MessageRow?: ComponentType<ChatMessageRowRendererProps> | undefined;
  /**
   * Groups adjacent message rows with the same non-null key into a `run` for
   * the custom `MessageRow` (ChatList). A date or unread divider breaks a run.
   */
  groupKey?:
    | ((paint: ChatPaintRow, conversation: ConversationItem | undefined) => string | null)
    | undefined;
  /** Replaces the message content of each ChatThread row (date/reply dividers stay). */
  ThreadMessageRow?: ComponentType<ThreadMessageRowProps> | undefined;
  /**
   * Replaces the fading `MessageHighlight` on the message an open landed on
   * (an Activity or notification tap), in ChatList and ChatThread. In
   * ChatThread it wraps the message alone, not its date or reply divider.
   */
  TargetHighlight?: ComponentType<ChatTargetHighlightProps> | undefined;
  /** Replaces UnreadMessagesDivider in ChatList. */
  UnreadDivider?: ComponentType | undefined;
  /** Replaces the date separator row (ChatList) or inline date pill block (ChatThread). */
  DateRow?: ComponentType<DatePillProps> | undefined;
  /** Replaces the date that floats over the list while it scrolls (ChatList and ChatThread). */
  FloatingDate?: ComponentType<DatePillProps> | undefined;
  /** Fixed height of the replaced date row; unset keeps the row dynamically measured. */
  dateRowHeight?: number | undefined;
  /** Fixed height of the replaced unread divider row. */
  unreadDividerHeight?: number | undefined;
  /** Formats ChatThread's date rows and floating date; unset keeps `formatDateLabel`. */
  formatThreadDate?: ((timestamp: number) => string) | undefined;
  /** False drops the date row above the thread's root message (ChatThread); unset keeps it. */
  showThreadRootDate?: boolean | undefined;
  /** Replaces the "N replies" divider under the thread's root message (ChatThread). */
  ReplyDivider?: ComponentType<{ replyCount: number }> | undefined;
  /**
   * Replaces the per-row height estimate that seeds the list's item size
   * (ChatList). `previous` is the message row directly above, when there is one.
   */
  estimateMessageHeight?: ((row: ChatPaintRow, previous?: ChatPaintRow) => number) | undefined;
  /**
   * How far past the screen the list keeps rows drawn (ChatList and
   * ChatThread), so a fast fling lands on rows rather than blank space. Unset
   * keeps each list's own value.
   */
  listDrawDistance?: number | undefined;
  /** Replaces each block of skeleton rows the list shows while it first opens (ChatList and ChatThread). */
  Skeleton?: ComponentType | undefined;
  /**
   * Keep the skeleton up over loaded rows until the list first paints them
   * (ChatList). The list lays its rows out unseen first, which otherwise reads
   * as an empty room for a beat.
   */
  skeletonUntilFirstPaint?: boolean | undefined;
  /**
   * Replaces the words of the list's full-screen notices: the failed first
   * load, an unavailable or unplaceable message (ChatList and ChatThread). The
   * overlay around them, and when it shows, stay the list's.
   */
  ListNotice?: ComponentType<ChatListNoticeProps> | undefined;
  /**
   * Drawn when the list has loaded and holds no messages. ChatList shows
   * nothing there without it; ChatThread keeps its "No messages yet" line.
   */
  ListEmpty?: ComponentType<ChatListEmptyProps> | undefined;
};

export type ChatTargetHighlightProps = {
  /** The row is the one the open landed on. */
  enabled: boolean;
  children: ReactNode;
};

export type ChatListNoticeProps = {
  title: string;
  detail?: string | undefined;
  /** Shows a "Try again" action; the notice is not interactive without it. */
  onRetry?: (() => void) | undefined;
};

export type ChatListEmptyProps = {
  surface: 'channel' | 'thread';
};

/** A header drawn in place of the classic thread header (ChatThread). */
type ChatSurfaceHeader = {
  Header: ComponentType<{ channelId: string; threadId: string; onBack: () => void }>;
  /** The height the list leaves clear for it, given the top safe-area inset. */
  height: (insetTop: number) => number;
  /**
   * The messages scroll under it rather than starting below it, inside a
   * `BlurTarget` its backdrop can blur.
   */
  floats?: boolean | undefined;
};

/** A composer in place of the classic input, with the room it takes. */
type ChatSurfaceComposer = {
  /** The thread's reply input (ChatThread); a room draws its own input. */
  Input?: ComponentType<ConversationInputProps> | undefined;
  /** Least height the composer occupies. */
  minimumHeight: (safeAreaBottom: number, includeBottomSafeArea: boolean) => number;
  /** See `ChatComposerDock`'s `intrinsicContentHeight`. */
  intrinsicHeight?: boolean | undefined;
  /**
   * False keeps the composer up while the list shows its opening placeholder,
   * for a composer that paints its own opaque surface. Unset holds it.
   */
  holdWhileOpening?: boolean | undefined;
};

/**
 * Everything a redesigned surface swaps into the classic thread (ChatThread)
 * and room (`useChatChannelController` and its controllers). Unset, or any
 * part left unset, keeps the classic look. Pass a module-level constant so the
 * surfaces never see a new skin between renders.
 */
export type ChatSurfaceSkin = {
  rows?: ChatRowRenderers | undefined;
  header?: ChatSurfaceHeader | undefined;
  composer?: ChatSurfaceComposer | undefined;
  /** Replaces the bottom-sheet message actions view. */
  ActionsView?: ComponentType<MessageActionsViewProps> | undefined;
  /** Called once the actions sheet, and any view it opened, has gone. */
  onActionsDismiss?: (() => void) | undefined;
  ScrollToBottomButton?: ComponentType<ChatComposerScrollToBottomButtonProps> | undefined;
  /** Background class of the thread surface (ChatThread). */
  surfaceClassName?: string | undefined;
  /**
   * A thread of at most this many rows opens at its parent, top-aligned, read
   * from the top (ChatThread). Unset, every thread opens at its latest reply.
   */
  startShortThreadsAtTop?: number | undefined;
};
