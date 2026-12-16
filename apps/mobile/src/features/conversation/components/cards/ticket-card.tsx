import { memo, useMemo, type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { User } from 'lucide-react-native';
import { parseTicketMd } from '@xyne/shared';

import { MONO_FONT } from '@/src/features/chat/v2/components/conversation-composer/utils/markdownStyle';
import { getSenderAvatarFallbackUser } from '@/src/features/chat/v2/paint/chatPaintAvatarFallback';
import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  TICKET_ASSIGNEE_RADIUS,
  TICKET_ASSIGNEE_SIZE,
  TICKET_CARD_RADIUS,
  TICKET_NOTCH_RADIUS,
  TICKET_NUMBER_GAP,
  TICKET_NUMBER_ROW_HEIGHT,
  TICKET_PRIORITY_BAR_GAP,
  TICKET_PRIORITY_BAR_HEIGHTS,
  TICKET_PRIORITY_BAR_RADIUS,
  TICKET_PRIORITY_BAR_WIDTH,
  TICKET_STATUS_FILL,
  TICKET_STATUS_RING,
  TICKET_STATUS_SIZE,
  TICKET_STUB_GAP,
  TICKET_STUB_PADDING_X,
  TICKET_STUB_PADDING_Y,
  TICKET_STUB_RADIUS,
  TICKET_TITLE_LINE_HEIGHT,
  TICKET_TRAILING_GAP,
  TICKET_UNASSIGNED_ICON_SIZE,
} from '../../constants/message-rows';
import { FIXED_ROW_MAX_FONT_SCALE } from '../../constants/interaction';
import {
  ticketCardLabel,
  ticketCardModel,
  type TicketPriorityMark,
  type TicketStatusGlyph,
} from '../../model/ticket-card';
import { useConversationPalette } from '../conversation-palette';
import { MessageCardFrame } from './message-card-frame';
import { PersonFace } from '../person-face';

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
/** Figma Type/Code: 14 on 20 mono, in Text/Lowest. */
const CODE_FONT_SIZE = 14;
const CODE_LINE_HEIGHT = 20;
const NUMBER_STYLE = {
  fontFamily: MONO_FONT,
  fontSize: CODE_FONT_SIZE,
  lineHeight: CODE_LINE_HEIGHT,
} as const;
const TITLE_STYLE = { lineHeight: TICKET_TITLE_LINE_HEIGHT } as const;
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
          <StatusGlyph glyph={model.status.glyph} />
          <Text
            className='shrink text-spaces-subtle'
            style={NUMBER_STYLE}
            numberOfLines={1}
            maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
          >
            {model.number}
          </Text>
        </View>
        <View className='flex-row items-center' style={TRAILING_STYLE}>
          {model.priority ? <PriorityBars priority={model.priority} /> : null}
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
        className='text-[16px] font-medium tracking-[-0.24px] text-spaces-foreground'
        style={TITLE_STYLE}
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

const RING_STYLE = {
  width: TICKET_STATUS_SIZE,
  height: TICKET_STATUS_SIZE,
  borderRadius: TICKET_STATUS_SIZE / 2,
  borderWidth: TICKET_STATUS_RING,
} as const;
const DASHED_RING_STYLE = { ...RING_STYLE, borderStyle: 'dashed' } as const;
const FILL_STYLE = {
  width: TICKET_STATUS_FILL,
  height: TICKET_STATUS_FILL,
  borderRadius: TICKET_STATUS_FILL / 2,
} as const;
const HALF_FILL_STYLE = { width: TICKET_STATUS_FILL / 2, height: TICKET_STATUS_FILL } as const;

const RING_CLASS: Readonly<Record<TicketStatusGlyph, string>> = {
  todo: 'border-spaces-subtle',
  inProgress: 'border-spaces-warning',
  done: 'border-spaces-success-soft-foreground',
  blocked: 'border-spaces-danger',
};

/** Figma "Ticket / Status": a 14 ring, its fill showing how far the ticket has got. */
export function StatusGlyph({ glyph }: { glyph: TicketStatusGlyph }): ReactElement {
  return (
    <View
      className={`items-center justify-center ${RING_CLASS[glyph]}`}
      style={glyph === 'todo' ? DASHED_RING_STYLE : RING_STYLE}
    >
      {glyph === 'done' ? (
        <View className='bg-spaces-success-soft-foreground' style={FILL_STYLE} />
      ) : null}
      {glyph === 'inProgress' ? (
        <View className='flex-row overflow-hidden' style={FILL_STYLE}>
          <View style={HALF_FILL_STYLE} />
          <View className='bg-spaces-warning' style={HALF_FILL_STYLE} />
        </View>
      ) : null}
    </View>
  );
}

const BARS_STYLE = { columnGap: TICKET_PRIORITY_BAR_GAP } as const;
const BAR_STYLES = TICKET_PRIORITY_BAR_HEIGHTS.map(height => ({
  width: TICKET_PRIORITY_BAR_WIDTH,
  height,
  borderRadius: TICKET_PRIORITY_BAR_RADIUS,
}));

/** Figma "Ticket / Priority": three rising bars, as many lit as the priority is high. */
export function PriorityBars({ priority }: { priority: TicketPriorityMark }): ReactElement {
  const litClass = priority.isUrgent ? 'bg-spaces-danger' : 'bg-spaces-foreground';
  return (
    <View className='flex-row items-end' style={BARS_STYLE}>
      {BAR_STYLES.map((style, index) => (
        <View
          key={style.height}
          className={index < priority.lit ? litClass : 'bg-spaces-border'}
          style={style}
        />
      ))}
    </View>
  );
}
