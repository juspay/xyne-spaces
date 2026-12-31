import { ChevronDown, Ellipsis } from 'lucide-react-native';
import { memo, useState, type ReactElement } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';
import { scheduleOnRN } from 'react-native-worklets';

import { haptics } from '@/src/utils/haptics';

import {
  CHANNEL_ROW_HEIGHT,
  CHANNEL_ROW_PADDING_X,
  CHANNEL_ROWS_OVERSCAN,
  SECTION_CHEVRON_SIZE,
  SECTION_MORE_ICON_SIZE,
  SECTION_HEADER_HEIGHT,
  SECTION_TOGGLE_MS,
} from '../constants';
import { useChannelActions } from '../hooks/use-channel-actions';
import type { ChannelGroup } from '../model/layout';
import { openChannelsGroupOptions, openSectionOptions } from '../state/section-picker-store';
import { ChannelRow } from './channel-row';

const TOGGLE = { duration: SECTION_TOGGLE_MS, easing: Easing.out(Easing.cubic) } as const;

type RowsProps = {
  ids: readonly string[];
  /** On screen with the list at its top, so drawn at once rather than after layout. */
  startsOnScreen: boolean;
  /** Where the first row sits in the scrolled content; `null` until laid out. */
  top: SharedValue<number | null>;
  scrollOffset: SharedValue<number>;
};

/**
 * The rows near the screen, however many the group holds.
 *
 * A row is a fixed size, so which ones are near follows from the scroll offset
 * alone. Keyed by channel, so an open row menu stays with its channel when a
 * new message reorders the list.
 */
function Rows({ ids, startsOnScreen, top, scrollOffset }: RowsProps): ReactElement {
  const { height } = useWindowDimensions();
  const drawn = Math.ceil(height / CHANNEL_ROW_HEIGHT) + CHANNEL_ROWS_OVERSCAN * 2 + 1;
  const [first, setFirst] = useState(startsOnScreen ? -CHANNEL_ROWS_OVERSCAN : -drawn);
  const start = Math.max(first, 0);
  const count = ids.length;

  useAnimatedReaction(
    () => {
      if (top.value === null) return null;
      const atTop = Math.floor((scrollOffset.value - top.value) / CHANNEL_ROW_HEIGHT);
      return Math.min(Math.max(atTop - CHANNEL_ROWS_OVERSCAN, -drawn), count);
    },
    (next, previous) => {
      if (next !== null && next !== previous) scheduleOnRN(setFirst, next);
    },
    [count, drawn],
  );

  return (
    <View style={{ height: count * CHANNEL_ROW_HEIGHT }}>
      {ids.slice(start, Math.max(first + drawn, 0)).map((id, offset) => (
        <View
          key={id}
          className='absolute inset-x-0'
          style={{ top: (start + offset) * CHANNEL_ROW_HEIGHT }}
        >
          <ChannelRow id={id} />
        </View>
      ))}
    </View>
  );
}

function Header({ group }: { group: ChannelGroup }): ReactElement {
  const { toggleGroup } = useChannelActions();
  const muted = useCSSVariable('--color-spaces-muted') as string;

  const isCollapsed = group.isCollapsed;
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(isCollapsed ? '-90deg' : '0deg', TOGGLE) }],
  }));

  const title = (
    <Text numberOfLines={1} className='shrink text-body-sm font-spaces-medium text-spaces-muted'>
      {group.title}
    </Text>
  );

  return (
    <View
      className='flex-row items-center'
      style={{ height: SECTION_HEADER_HEIGHT, paddingHorizontal: CHANNEL_ROW_PADDING_X }}
    >
      {group.isCollapsible ? (
        <Pressable
          accessibilityRole='button'
          accessibilityState={{ expanded: !group.isCollapsed }}
          accessibilityLabel={group.title}
          onPress={() => toggleGroup(group)}
          className='h-full flex-1 flex-row items-center gap-1.5'
        >
          {title}
          <Animated.View style={chevronStyle}>
            <ChevronDown size={SECTION_CHEVRON_SIZE} color={muted} strokeWidth={2.2} />
          </Animated.View>
        </Pressable>
      ) : (
        <View accessibilityRole='header' className='h-full flex-1 flex-row items-center'>
          {title}
        </View>
      )}
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`${group.title} options`}
        hitSlop={8}
        onPress={() => {
          void haptics.selection();
          if (group.kind === 'section') openSectionOptions(group.id);
          else openChannelsGroupOptions();
        }}
        className='h-full items-center justify-center pl-3'
      >
        <Ellipsis size={SECTION_MORE_ICON_SIZE} color={muted} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

/**
 * Height and opacity follow the group's collapsed flag through one timing, so
 * the rows and the chevron move together and the groups below ride up with
 * them. Height comes from the row count because a row is a fixed size.
 */
function Body({
  group,
  ...rows
}: Omit<RowsProps, 'ids'> & {
  group: ChannelGroup;
}): ReactElement {
  const isCollapsed = group.isCollapsed;
  // Kept once opened, so the rows are still there to be seen folding away.
  const [wasOpened, setWasOpened] = useState(!isCollapsed);
  if (!isCollapsed && !wasOpened) setWasOpened(true);
  const expandedHeight = group.channelIds.length * CHANNEL_ROW_HEIGHT;

  const style = useAnimatedStyle(() => ({
    height: withTiming(isCollapsed ? 0 : expandedHeight, TOGGLE),
    opacity: withTiming(isCollapsed ? 0 : 1, TOGGLE),
  }));

  return (
    <Animated.View
      style={[{ overflow: 'hidden' }, style]}
      pointerEvents={isCollapsed ? 'none' : 'auto'}
      importantForAccessibility={isCollapsed ? 'no-hide-descendants' : 'auto'}
    >
      {wasOpened ? <Rows ids={group.channelIds} {...rows} /> : null}
    </Animated.View>
  );
}

/**
 * One group: a header and the rows beneath it. `flat` is the headerless list
 * shown under a filter chip, so it is plain rows with nothing to fold.
 */
export const ChannelGroupView = memo(function ChannelGroupView({
  group,
  startsOnScreen,
  scrollOffset,
}: Pick<RowsProps, 'startsOnScreen' | 'scrollOffset'> & {
  group: ChannelGroup;
}): ReactElement {
  const isFlat = group.kind === 'flat';
  const top = useSharedValue<number | null>(null);
  const rows = { startsOnScreen, top, scrollOffset };

  return (
    <View
      onLayout={({ nativeEvent }) => {
        top.value = nativeEvent.layout.y + (isFlat ? 0 : SECTION_HEADER_HEIGHT);
      }}
    >
      {isFlat ? (
        <Rows ids={group.channelIds} {...rows} />
      ) : (
        <>
          <Header group={group} />
          <Body group={group} {...rows} />
        </>
      )}
    </View>
  );
});
