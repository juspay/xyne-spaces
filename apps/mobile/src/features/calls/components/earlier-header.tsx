import { memo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Tabs } from '@/src/ui/tabs';
import { cn } from '@/src/utils/cn';

import { useCallsSurface } from '../hooks/use-calls-surface';
import { CALLS_FILTERS, type CallsFilter } from '../model/calls-list';

const CAPSULE_HEIGHT = 36;
/** The chosen filter's pill: 3 in from the capsule's top and bottom. */
const PILL_HEIGHT = CAPSULE_HEIGHT - 6;
const PILL_PAD_X = 12;

type EarlierHeaderProps = {
  filter: CallsFilter;
  onFilterChange: (filter: CallsFilter) => void;
};

/**
 * "Earlier", with the filter over the calls below it: labels on a capsule the
 * colour of a card, the chosen one in the accent on a pill that slides
 * between them.
 */
export const EarlierHeader = memo(function EarlierHeader({
  filter,
  onFilterChange,
}: EarlierHeaderProps): ReactElement {
  const { card } = useCallsSurface();
  const accentSoft = useCSSVariable(cssVar('accent-soft')) as string;

  return (
    <View className='flex-row items-center gap-2 px-4 pb-1.5 pt-[18px]'>
      <Text
        accessibilityRole='header'
        className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
      >
        Earlier
      </Text>
      <View className={cn('rounded-full', card)} style={styles.capsule}>
        <Tabs.Root value={filter} onValueChange={next => onFilterChange(next as CallsFilter)}>
          <Tabs.List
            accessibilityLabel='Filter earlier calls'
            style={styles.list}
            contentContainerStyle={styles.content}
          >
            <Tabs.Indicator style={[styles.pill, { backgroundColor: accentSoft }]} />
            {CALLS_FILTERS.map(option => (
              <Tabs.Trigger key={option.value} value={option.value} style={styles.trigger}>
                {({ selected }) => (
                  <Text
                    className={cn(
                      'text-body-xs font-spaces-medium',
                      selected ? 'text-spaces-accent-soft-foreground' : 'text-spaces-muted',
                    )}
                  >
                    {option.label}
                  </Text>
                )}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  capsule: { height: CAPSULE_HEIGHT },
  list: { flexGrow: 0, height: CAPSULE_HEIGHT },
  content: { alignItems: 'center', paddingHorizontal: 3, gap: 2 },
  pill: { top: (CAPSULE_HEIGHT - PILL_HEIGHT) / 2, height: PILL_HEIGHT },
  trigger: {
    height: PILL_HEIGHT,
    paddingHorizontal: PILL_PAD_X,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
