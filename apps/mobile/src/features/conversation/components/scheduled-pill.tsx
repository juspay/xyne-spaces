import { ChevronRight, Clock } from 'lucide-react-native';
import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useCSSVariable } from 'uniwind';

import type { ScheduledBannerViewProps } from '@/src/components/input-composer/upcoming-scheduled-banner';

import {
  SCHEDULED_PILL_GAP,
  SCHEDULED_PILL_HEIGHT,
  SCHEDULED_PILL_ICON_SIZE,
  SCHEDULED_PILL_MARGIN_BOTTOM,
  SCHEDULED_PILL_PADDING_X,
} from '../constants/composer';
import { MIN_TOUCH_TARGET } from '../constants/interaction';
import { useNow } from '../hooks/use-now';
import { scheduledPillAccessibilityLabel, scheduledPillLabel } from '../model/schedule-time';
import { colorOf } from '../model/token-color';

/** Up and down to 44; the pill is already wider than that. */
const HIT_SLOP_Y = (MIN_TOUCH_TARGET - SCHEDULED_PILL_HEIGHT) / 2;
const HIT_SLOP = { top: HIT_SLOP_Y, bottom: HIT_SLOP_Y } as const;

/**
 * The conversation's scheduled-message notice: a quiet pill above the card, in line
 * with it and 4 above it, saying when the next one sends.
 * A tap opens the scheduled list, as the classic strip does.
 */
export const ScheduledPill = memo(function ScheduledPill({
  upcomingCount,
  earliestScheduledFor,
  onPress,
}: ScheduledBannerViewProps): ReactElement {
  const [mutedToken, subtleToken] = useCSSVariable([
    '--color-spaces-muted',
    '--color-spaces-subtle',
  ]);
  const next = new Date(earliestScheduledFor);
  // "Tomorrow" turns to "Today" at midnight without the props changing.
  const now = new Date(useNow());

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={scheduledPillAccessibilityLabel(upcomingCount, next, now)}
      hitSlop={HIT_SLOP}
      onPress={onPress}
      className='max-w-full flex-row items-center self-start rounded-full bg-spaces-surface active:opacity-pressed'
      style={styles.pill}
    >
      <Clock size={SCHEDULED_PILL_ICON_SIZE} color={colorOf(mutedToken)} />
      <Text numberOfLines={1} className='shrink text-body-xs font-spaces-normal text-spaces-muted'>
        {scheduledPillLabel(upcomingCount, next, now)}
      </Text>
      <ChevronRight size={SCHEDULED_PILL_ICON_SIZE} color={colorOf(subtleToken)} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  pill: {
    minHeight: SCHEDULED_PILL_HEIGHT,
    paddingHorizontal: SCHEDULED_PILL_PADDING_X,
    columnGap: SCHEDULED_PILL_GAP,
    marginBottom: SCHEDULED_PILL_MARGIN_BOTTOM,
  },
});
