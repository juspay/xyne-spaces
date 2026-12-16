import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { memo, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import type { CallDisplayData } from '@/src/types/calls';
import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { dayLabel, nextCallBadge, timeRange } from '../model/calls-list';

type NextCallCardProps = {
  /** Scheduled calls still to start, soonest first. The first is the one shown large. */
  calls: readonly CallDisplayData[];
  now: number;
  onPress: (call: CallDisplayData) => void;
};

/** "10:30 – 11:00 · #mobile". */
function whenAndWhere(call: CallDisplayData): string {
  const when = call.startsAt === null ? '' : timeRange(call.startsAt, call.endsAt);
  return call.channel ? `${when} · #${call.channel.name}` : when;
}

/** "6 invited · repeats". */
function whoAndHowOften(call: CallDisplayData): string {
  const invited = call.participantCount > 0 ? `${call.participantCount + 1} invited` : 'Just you';
  return call.recurringSeriesId ? `${invited} · repeats` : invited;
}

/**
 * The next scheduled call, with a countdown, and the rest folded under it.
 * It can't be joined before it starts; at its start it moves up to Live now.
 */
export const NextCallCard = memo(function NextCallCard({
  calls,
  now,
  onPress,
}: NextCallCardProps): ReactElement | null {
  const { card } = useCallsSurface();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const [expanded, setExpanded] = useState(false);

  const next = calls[0];
  if (!next || next.startsAt === null) return null;

  const badge = nextCallBadge(next.startsAt, now);
  const rest = calls.slice(1);
  const Chevron = expanded ? ChevronUp : ChevronDown;

  return (
    <View className={cn('mx-4 overflow-hidden rounded-2xl', card)}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`${next.displayTitle}, ${badge.top} ${badge.main} ${badge.bottom}, ${whenAndWhere(next)}`}
        accessibilityHint='Shows the call'
        onPress={() => {
          void haptics.buttonTap();
          onPress(next);
        }}
        className='flex-row items-center gap-3 py-3.5 pl-4 pr-3.5 active:bg-spaces-fill'
      >
        <View className='w-11 items-center rounded-xl bg-spaces-accent-soft py-1.5'>
          <Text className='text-body-2xs font-spaces-semibold text-spaces-accent-soft-foreground'>
            {badge.top}
          </Text>
          <Text className='text-h3 font-spaces-bold text-spaces-accent-soft-foreground'>
            {badge.main}
          </Text>
          <Text className='text-body-2xs font-spaces-semibold text-spaces-accent-soft-foreground'>
            {badge.bottom}
          </Text>
        </View>
        <View className='min-w-0 flex-1 gap-0.5'>
          <Text numberOfLines={1} className='text-h4 font-spaces-semibold text-spaces-foreground'>
            {next.displayTitle}
          </Text>
          <Text numberOfLines={1} className='text-body-sm text-spaces-muted'>
            {whenAndWhere(next)}
          </Text>
          <Text numberOfLines={1} className='text-body-sm text-spaces-muted'>
            {whoAndHowOften(next)}
          </Text>
        </View>
      </Pressable>

      {rest.length > 0 ? (
        <>
          <Pressable
            accessibilityRole='button'
            accessibilityState={{ expanded }}
            accessibilityLabel={`${rest.length} more scheduled`}
            onPress={() => {
              void haptics.selection();
              setExpanded(value => !value);
            }}
            className='flex-row items-center gap-1.5 border-t border-spaces-separator px-4 py-3 active:bg-spaces-fill'
          >
            <Text numberOfLines={1} className='flex-1 text-body-sm text-spaces-muted'>
              {expanded
                ? 'Show less'
                : `${rest.length} more · ${rest
                    .slice(0, 2)
                    .map(c => c.displayTitle)
                    .join(', ')}`}
            </Text>
            <Chevron size={ICON_SIZE.sm} color={muted} strokeWidth={2} />
          </Pressable>
          {expanded
            ? rest.map(call => (
                <Pressable
                  key={call.id}
                  accessibilityRole='button'
                  onPress={() => {
                    void haptics.buttonTap();
                    onPress(call);
                  }}
                  className='flex-row items-center gap-3 border-t border-spaces-separator px-4 py-3 active:bg-spaces-fill'
                >
                  <View className='min-w-0 flex-1 gap-0.5'>
                    <Text
                      numberOfLines={1}
                      className='text-h4 font-spaces-medium text-spaces-foreground'
                    >
                      {call.displayTitle}
                    </Text>
                    <Text numberOfLines={1} className='text-body-sm text-spaces-muted'>
                      {call.startsAt === null
                        ? whenAndWhere(call)
                        : `${dayLabel(call.startsAt, now)}, ${whenAndWhere(call)}`}
                    </Text>
                  </View>
                </Pressable>
              ))
            : null}
        </>
      ) : null}
    </View>
  );
});
