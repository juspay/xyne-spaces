import { memo, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { User } from 'lucide-react-native';
import { parseTicketMd } from '@xyne/shared';

import { getSenderAvatarFallbackUser } from '@/src/features/chat/v2/paint/chatPaintAvatarFallback';
import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  TICKET_ASSIGNEE_RADIUS,
  TICKET_ASSIGNEE_SIZE,
  TICKET_CARD_RADIUS,
  TICKET_MARK_SIZE,
  TICKET_NOTCH_RADIUS,
  TICKET_NUMBER_GAP,
  TICKET_NUMBER_ROW_HEIGHT,
  TICKET_STUB_GAP,
  TICKET_STUB_PADDING_X,
  TICKET_STUB_PADDING_Y,
  TICKET_STUB_RADIUS,
  TICKET_TRAILING_GAP,
  TICKET_UNASSIGNED_ICON_SIZE,
} from '../../constants/message-rows';
import { FIXED_ROW_MAX_FONT_SCALE } from '../../constants/interaction';
import { ticketCardLabel, ticketCardModel } from '../../model/ticket-card';
import { useConversationPalette } from '../conversation-palette';
import { MessageCardFrame } from './message-card-frame';
import { PersonFace } from '../person-face';
import { TicketPriorityIcon, TicketStatusIcon } from '@/src/ui/icons';

const STUB_STYLE = {
  paddingHorizontal: TICKET_STUB_PADDING_X,
  paddingVertical: TICKET_STUB_PADDING_Y,
  rowGap: TICKET_STUB_GAP,
} as const;

// Each notch is a circle of the frame's grey centred on the stub's edge, level
// with the gap between the two lines; the stub clips it to a half.
const NOTCH_STYLE = {
  position: 'absolute',
  top: '50%',
  marginTop: -TICKET_NOTCH_RADIUS,
  width: TICKET_NOTCH_RADIUS * 2,
  height: TICKET_NOTCH_RADIUS * 2,
  borderRadius: TICKET_NOTCH_RADIUS,
} as const;
const LEFT_NOTCH_STYLE = { ...NOTCH_STYLE, left: -TICKET_NOTCH_RADIUS } as const;
const RIGHT_NOTCH_STYLE = { ...NOTCH_STYLE, right: -TICKET_NOTCH_RADIUS } as const;

const TOP_LINE_STYLE = { height: TICKET_NUMBER_ROW_HEIGHT } as const;
const LEAD_STYLE = { columnGap: TICKET_NUMBER_GAP } as const;
const TRAILING_STYLE = { columnGap: TICKET_TRAILING_GAP } as const;
const UNASSIGNED_STYLE = {
  width: TICKET_ASSIGNEE_SIZE,
  height: TICKET_ASSIGNEE_SIZE,
  borderRadius: TICKET_ASSIGNEE_RADIUS,
} as const;

type TicketCardProps = {
  ticket: TicketPreview;
  /** The conversation's ticket record, for the status stage and the ETA the preview leaves out. */
  ticketMd: string | null | undefined;
  /**
   * Makes the card its own tap target (the thread's parent ticket). Without
   * it the card is inert and the row's tap opens the ticket.
   */
  onPress?: (() => void) | undefined;
  /** Passed with `onPress`, so the card's own pressable does not swallow the hold. */
  onLongPress?: (() => void) | undefined;
};

/**
 * A ticket in a message (Figma Widgets "Ticket · number first"): a stub
 * notched between its two lines. The top line leads with how far the ticket
 * has got and its number, and ends with its priority and who is on it; the
 * title is one line under it. Every state on the Widgets page (just raised,
 * picked up, working on it, urgent, stuck, late, done, nothing set) is this
 * one layout with different marks.
 */
export const TicketCard = memo(function TicketCard({
  ticket,
  ticketMd,
  onPress,
  onLongPress,
}: TicketCardProps): ReactElement {
  const record = useMemo(() => parseTicketMd(ticketMd ?? null), [ticketMd]);
  const model = useMemo(() => ticketCardModel(ticket, record), [record, ticket]);
  const assignee = getSenderAvatarFallbackUser(ticket.assignee);

  return (
    <MessageCardFrame
      radius={TICKET_CARD_RADIUS}
      innerRadius={TICKET_STUB_RADIUS}
      innerStyle={STUB_STYLE}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole='button'
      accessibilityLabel={
        onPress ? ticketCardLabel(model, ticket.assignee?.displayName ?? null) : undefined
      }
      accessibilityHint='Opens the ticket'
    >
      <View className='bg-spaces-surface' style={LEFT_NOTCH_STYLE} />
      <View className='bg-spaces-surface' style={RIGHT_NOTCH_STYLE} />
      <View className='flex-row items-center justify-between' style={TOP_LINE_STYLE}>
        <View className='min-w-0 shrink flex-row items-center' style={LEAD_STYLE}>
          <TicketStatusIcon status={model.status.value} size={TICKET_MARK_SIZE} />
          <Text
            className='shrink font-spaces-mono text-code text-spaces-subtle'
            numberOfLines={1}
            maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
          >
            {model.number}
          </Text>
        </View>
        <View className='flex-row items-center' style={TRAILING_STYLE}>
          {model.priority ? (
            <TicketPriorityIcon priority={model.priority.value} size={TICKET_MARK_SIZE} />
          ) : null}
          {assignee ? (
            <PersonFace
              userId={assignee.id}
              size={TICKET_ASSIGNEE_SIZE}
              radius={TICKET_ASSIGNEE_RADIUS}
              fallbackUser={assignee}
            />
          ) : (
            <UnassignedFace />
          )}
        </View>
      </View>
      <Text
        className='text-h4 font-spaces-medium text-spaces-foreground'
        numberOfLines={1}
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
      >
        {model.title}
      </Text>
    </MessageCardFrame>
  );
});

/** Figma "Avatar / Unassigned": a ghost face, dashed, for a ticket no one is on yet. */
function UnassignedFace(): ReactElement {
  const { subtle } = useConversationPalette();
  return (
    <View
      className='items-center justify-center border border-dashed border-spaces-subtle'
      style={UNASSIGNED_STYLE}
    >
      <User size={TICKET_UNASSIGNED_ICON_SIZE} color={subtle} />
    </View>
  );
}
