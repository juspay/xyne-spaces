import { memo, useCallback, type ReactElement } from 'react';
import { Text, View, type LayoutChangeEvent } from 'react-native';

import type { DatePillProps } from '@/src/components/chat/date-pill';

import { MESSAGE_PADDING_X } from '../constants/message-rows';
import {
  DATE_RULE_GAP,
  DATE_RULE_THICKNESS,
  DIVIDER_HEIGHT,
  DIVIDER_PADDING_BOTTOM,
  DIVIDER_PADDING_TOP,
  FLOATING_DATE_INSET_TOP,
  FLOATING_DATE_PADDING_X,
  FLOATING_DATE_PADDING_Y,
  NEW_TAG_PADDING_X,
  NEW_TAG_PADDING_Y,
  NEW_TAG_RADIUS,
  REPLIES_RULE_PADDING_Y,
} from '../constants/conversation';
import { replyCountLabel } from '../model/thread-strip';
import { FIXED_ROW_MAX_FONT_SCALE } from '../constants/interaction';

const DIVIDER_STYLE = {
  height: DIVIDER_HEIGHT,
  paddingTop: DIVIDER_PADDING_TOP,
  paddingBottom: DIVIDER_PADDING_BOTTOM,
} as const;

const DATE_ROW_STYLE = {
  ...DIVIDER_STYLE,
  paddingHorizontal: MESSAGE_PADDING_X,
  gap: DATE_RULE_GAP,
} as const;
const DATE_RULE_STYLE = { height: DATE_RULE_THICKNESS } as const;
const NEW_ROW_STYLE = { ...DIVIDER_STYLE, paddingHorizontal: MESSAGE_PADDING_X } as const;
const NEW_TAG_STYLE = {
  borderRadius: NEW_TAG_RADIUS,
  paddingHorizontal: NEW_TAG_PADDING_X,
  paddingVertical: NEW_TAG_PADDING_Y,
} as const;

const FLOATING_DATE_ROW_STYLE = { paddingTop: FLOATING_DATE_INSET_TOP } as const;
const FLOATING_DATE_STYLE = {
  paddingHorizontal: FLOATING_DATE_PADDING_X,
  paddingVertical: FLOATING_DATE_PADDING_Y,
} as const;

/** Where unread messages start: an accent line with a "NEW" tag at its right end, as in Discord. */
export function UnreadDivider(): ReactElement {
  return (
    <View className='flex-row items-center' style={NEW_ROW_STYLE}>
      <View className='flex-1 bg-spaces-accent' style={DATE_RULE_STYLE} />
      <View className='bg-spaces-accent' style={NEW_TAG_STYLE}>
        <Text
          className='text-body-2xs font-spaces-bold text-spaces-accent-foreground'
          maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
        >
          NEW
        </Text>
      </View>
    </View>
  );
}

function DateLabel({ dateText }: { dateText: string }): ReactElement {
  return (
    <Text
      className='text-body-sm font-spaces-medium text-spaces-subtle'
      maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
    >
      {dateText}
    </Text>
  );
}

/** Hands the measured size on to the list, with one handler per mounted date. */
function useLayoutReport(onLayout: DatePillProps['onLayout']): (event: LayoutChangeEvent) => void {
  return useCallback(
    (event: LayoutChangeEvent): void => onLayout?.(event.nativeEvent.layout),
    [onLayout],
  );
}

/**
 * The day a run of messages was sent, between two hairlines. Its row is a fixed
 * height the list counts on.
 */
export const DateRow = memo(function DateRow({ dateText, onLayout }: DatePillProps): ReactElement {
  const handleLayout = useLayoutReport(onLayout);
  return (
    <View
      collapsable={false}
      className='flex-row items-center'
      style={DATE_ROW_STYLE}
      onLayout={handleLayout}
    >
      <View className='flex-1 bg-spaces-border' style={DATE_RULE_STYLE} />
      <DateLabel dateText={dateText} />
      <View className='flex-1 bg-spaces-border' style={DATE_RULE_STYLE} />
    </View>
  );
});

/**
 * The day of the messages at the top while the list scrolls: the date row's
 * words on a background pill, so they stay readable over the messages.
 */
export const FloatingDate = memo(function FloatingDate({
  dateText,
  onLayout,
}: DatePillProps): ReactElement {
  const handleLayout = useLayoutReport(onLayout);
  return (
    <View className='items-center' style={FLOATING_DATE_ROW_STYLE}>
      <View
        collapsable={false}
        className='rounded-full border border-spaces-border bg-spaces-background shadow-spaces-surface'
        style={FLOATING_DATE_STYLE}
        onLayout={handleLayout}
      >
        <DateLabel dateText={dateText} />
      </View>
    </View>
  );
});

const REPLIES_ROW_STYLE = {
  paddingHorizontal: MESSAGE_PADDING_X,
  paddingVertical: REPLIES_RULE_PADDING_Y,
  gap: DATE_RULE_GAP,
} as const;

/**
 * "3 replies" centred on a hairline between the thread's post and its replies,
 * in the accent so it reads as the thread's own mark and not as a date.
 */
export function RepliesRule({ replyCount }: { replyCount: number }): ReactElement {
  return (
    <View className='flex-row items-center' style={REPLIES_ROW_STYLE}>
      <View className='flex-1 bg-spaces-border' style={DATE_RULE_STYLE} />
      <Text
        className='text-body-sm font-spaces-medium text-spaces-accent'
        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
      >
        {replyCountLabel(replyCount)}
      </Text>
      <View className='flex-1 bg-spaces-border' style={DATE_RULE_STYLE} />
    </View>
  );
}
