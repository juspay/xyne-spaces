import { Dimensions } from 'react-native';

import { formatDatePill } from '@/src/components/chat/date-pill';
import type { ChatRowRenderers } from '@/src/features/chat/v2/components/chat/chat-renderers';

import { DateRow, FloatingDate, ReplyDivider, UnreadDivider } from './components/row-dividers';
import { LitRow } from './components/lit-row';
import { ConversationMessageRow } from './components/message-row';
import { ConversationThreadMessageRow } from './components/thread-message-row';
import { RoomEmpty } from './components/room-empty';
import { RoomNotice } from './components/room-notice';
import { RoomSkeleton } from './components/room-skeleton';
import { CONVERSATION_LIST_DRAW_DISTANCE, DIVIDER_HEIGHT } from './constants';
import { estimateFlatMessageHeight, flatTextLayout } from './model/row-estimate';

export const CONVERSATION_RENDERERS: ChatRowRenderers = {
  MessageRow: ConversationMessageRow,
  ThreadMessageRow: ConversationThreadMessageRow,
  UnreadDivider,
  DateRow,
  FloatingDate,
  ReplyDivider,
  // The thread reads its dates the way the room does; the header leads straight into the root message.
  formatThreadDate: formatDatePill,
  showThreadRootDate: false,
  dateRowHeight: DIVIDER_HEIGHT,
  unreadDividerHeight: DIVIDER_HEIGHT,
  estimateMessageHeight: (row, previous) =>
    estimateFlatMessageHeight(row, flatTextLayout(Dimensions.get('window').width), previous),
  listDrawDistance: CONVERSATION_LIST_DRAW_DISTANCE,
  Skeleton: RoomSkeleton,
  skeletonUntilFirstPaint: true,
  ListNotice: RoomNotice,
  ListEmpty: RoomEmpty,
  // Reactions and long press: the message an open landed on stays lit (Figma 4).
  TargetHighlight: LitRow,
};
