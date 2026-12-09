import { Dimensions } from 'react-native';

import { formatDatePill } from '@/src/components/chat/date-pill';
import type {
  ChatRowRenderers,
  ChatSurfaceSkin,
} from '@/src/features/chat/v2/components/chat/chat-renderers';
import { parseInitialMessageMdCached } from '@/src/features/chat/v2/paint/initialMessageCache';
import { GLASS_HEADER_BAR_HEIGHT } from '@/src/ui/glass-header/constants';

import { ThreadMessageInput } from './components/composer/message-input';
import { HoldMenu, ThreadHoldMenu } from './components/hold-menu';
import { JumpArrow } from './components/jump-arrow';
import { MessageRow } from './components/message-row';
import { ConversationEmpty, ConversationNotice } from './components/conversation-notice';
import { ConversationSkeleton } from './components/conversation-skeleton';
import { DateRow, FloatingDate, ReplyDivider, UnreadDivider } from './components/row-dividers';
import { TargetHighlight } from './components/target-highlight';
import { ThreadHeader } from './components/thread-header';
import { ThreadMessageRow } from './components/thread-message-row';
import {
  CONVERSATION_LIST_DRAW_DISTANCE,
  DIVIDER_HEIGHT,
  THREAD_START_AT_TOP_MAX_ROWS,
} from './constants/conversation';
import { clearHoldSource } from './model/hold-source-store';
import { estimateFlatMessageHeight, flatTextLayout } from './model/row-estimate';
import { participantOperation } from './model/system-event';
import { getMessageInputMinimumHeight } from './model/typing-bar';

const CONVERSATION_RENDERERS: ChatRowRenderers = {
  MessageRow,
  ThreadMessageRow,
  UnreadDivider,
  DateRow,
  FloatingDate,
  ReplyDivider,
  // The thread reads its dates the way the conversation does; the header leads straight into
  // the root message.
  formatThreadDate: formatDatePill,
  showThreadRootDate: false,
  dateRowHeight: DIVIDER_HEIGHT,
  unreadDividerHeight: DIVIDER_HEIGHT,
  estimateMessageHeight: (row, previous) =>
    estimateFlatMessageHeight(row, flatTextLayout(Dimensions.get('window').width), previous),
  listDrawDistance: CONVERSATION_LIST_DRAW_DISTANCE,
  // Only joins group: adds and removes already merge per admin on the backend.
  groupKey: (paint, conversation) =>
    paint.rowKind === 'SYSTEM' &&
    participantOperation(
      parseInitialMessageMdCached(conversation?.initial_message_md)?.metadata,
    ) === 'participants_joined'
      ? 'participants_joined'
      : null,
  Skeleton: ConversationSkeleton,
  skeletonUntilFirstPaint: true,
  ListNotice: ConversationNotice,
  ListEmpty: ConversationEmpty,
  // Reactions and long press: the message an open landed on stays lit.
  TargetHighlight,
};

/** The conversation's typing bar, as every skin sizes it. */
const TYPING_BAR = {
  minimumHeight: getMessageInputMinimumHeight,
  intrinsicHeight: true,
} as const;

/** The redesigned conversation: the classic channel screen's controller with these parts. */
export const CONVERSATION_CHANNEL_SKIN: ChatSurfaceSkin = {
  rows: CONVERSATION_RENDERERS,
  composer: {
    ...TYPING_BAR,
    // The typing bar draws its own surface, so it is up and usable from the
    // first frame rather than an empty slot while the messages arrive.
    holdWhileOpening: false,
  },
  ActionsView: HoldMenu,
  // The emoji and forward views close without the hold menu mounted, so the
  // held row is released here, once the sheet is finally gone.
  onActionsDismiss: clearHoldSource,
  ScrollToBottomButton: JumpArrow,
};

/**
 * A ticket's Thread tab: the conversation's parts around a thread, under the ticket's own
 * header.
 */
export const CONVERSATION_TICKET_SKIN: ChatSurfaceSkin = {
  ...CONVERSATION_CHANNEL_SKIN,
  // Held while opening, unlike the conversation's and the thread screen's.
  composer: { ...TYPING_BAR, Input: ThreadMessageInput },
  ActionsView: ThreadHoldMenu,
  surfaceClassName: 'bg-spaces-background',
};

/** The redesigned thread screen: the ticket tab's parts with the thread header, opening short threads at the top. */
export const CONVERSATION_THREAD_SKIN: ChatSurfaceSkin = {
  ...CONVERSATION_TICKET_SKIN,
  header: {
    Header: ThreadHeader,
    height: insetTop => insetTop + GLASS_HEADER_BAR_HEIGHT,
    floats: true,
  },
  composer: { ...TYPING_BAR, Input: ThreadMessageInput, holdWhileOpening: false },
  startShortThreadsAtTop: THREAD_START_AT_TOP_MAX_ROWS,
};
