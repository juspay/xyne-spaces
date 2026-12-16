import { memo, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { cn } from '@/src/utils/cn';
import { haptics } from '@/src/utils/haptics';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { CALLS_FILTERS, type CallsFilter } from '../model/calls-list';

type EarlierHeaderProps = {
  filter: CallsFilter;
  onFilterChange: (filter: CallsFilter) => void;
};

/** "Earlier", with the filter over the calls below it. */
export const EarlierHeader = memo(function EarlierHeader({
  filter,
  onFilterChange,
}: EarlierHeaderProps): ReactElement {
  const { card } = useCallsSurface();

  return (
    <View className='flex-row items-center gap-2 px-4 pb-1.5 pt-[18px]'>
      <Text
        accessibilityRole='header'
        className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
      >
        Earlier
      </Text>
      <View
        accessibilityRole='tablist'
        accessibilityLabel='Filter earlier calls'
        className={cn('flex-row gap-0.5 rounded-full p-[3px]', card)}
      >
        {CALLS_FILTERS.map(option => {
          const selected = option.value === filter;
          return (
            <Pressable
              key={option.value}
              accessibilityRole='tab'
              accessibilityState={{ selected }}
              onPress={() => {
                if (selected) return;
                void haptics.selection();
                onFilterChange(option.value);
              }}
              className={cn(
                'h-[30px] justify-center rounded-full px-3',
                selected && 'bg-spaces-accent-soft',
              )}
            >
              <Text
                className={cn(
                  'text-body-xs font-spaces-medium',
                  selected ? 'text-spaces-accent-soft-foreground' : 'text-spaces-muted',
                )}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});
