import type { ReactElement } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';

import { cn } from '@/src/utils/cn';

import { TICKET_CARD_RADIUS, TICKET_STUB_RADIUS } from '../../constants/message-rows';
import { useSkeletonPulse } from '../../hooks/use-skeleton-pulse';
import { MessageCardFrame } from '../cards/message-card-frame';

/** A card's place, line and the line's end, as bar widths. */
type PlaceholderWidths = readonly [place: string, line: string, rest: string];

/** A card's shape in grey bars: the loading list, and a card whose message has not arrived. */
function CardPlaceholder({
  widths: [place, line, rest],
}: {
  widths: PlaceholderWidths;
}): ReactElement {
  return (
    <MessageCardFrame
      radius={TICKET_CARD_RADIUS}
      innerRadius={TICKET_STUB_RADIUS}
      header={
        <View className='h-9 flex-row items-center gap-2 px-3'>
          <View className='size-4 rounded bg-spaces-foreground/10' />
          <View className={cn('h-3 rounded-full bg-spaces-foreground/10', place)} />
        </View>
      }
    >
      <View className='p-3'>
        <View className='flex-row items-center gap-2'>
          <View className='size-5 rounded-md bg-spaces-foreground/10' />
          <View className='h-3 w-24 rounded-full bg-spaces-foreground/10' />
        </View>
        <View className={cn('mt-3 h-3 rounded-full bg-spaces-foreground/10', line)} />
        <View className={cn('mt-2 h-3 rounded-full bg-spaces-foreground/10', rest)} />
      </View>
    </MessageCardFrame>
  );
}

const LOADING_WIDTHS: PlaceholderWidths = ['w-1/3', 'w-5/6', 'w-1/2'];

/**
 * One pulsing placeholder card: a card whose message has not arrived, or the
 * next page of a paginated list on its way.
 */
export function LoadingCard({ label }: { label: string }): ReactElement {
  const pulseStyle = useSkeletonPulse();
  return (
    <Animated.View
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel={label}
      style={pulseStyle}
    >
      <CardPlaceholder widths={LOADING_WIDTHS} />
    </Animated.View>
  );
}

/** One placeholder card each, with bars as wide as a place, a line and its end might be. */
const SKELETON_WIDTHS: readonly PlaceholderWidths[] = [
  ['w-1/3', 'w-5/6', 'w-1/2'],
  ['w-1/4', 'w-3/4', 'w-2/5'],
  ['w-2/5', 'w-11/12', 'w-2/3'],
  ['w-1/4', 'w-2/3', 'w-1/2'],
];

/** Cards in the real card's frame, under one shared pulse while the first page loads. */
export function CardsSkeleton({ label }: { label: string }): ReactElement {
  const pulseStyle = useSkeletonPulse();

  return (
    <Animated.View
      accessible
      accessibilityRole='progressbar'
      accessibilityLabel={label}
      className='pt-4'
      style={pulseStyle}
    >
      {SKELETON_WIDTHS.map((widths, index) => (
        <View key={index} className='px-3 pb-3'>
          <CardPlaceholder widths={widths} />
        </View>
      ))}
    </Animated.View>
  );
}
