import { type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Tabs } from '@/src/ui/tabs';
import { cn } from '@/src/utils/cn';

import { useCallsSurface } from '../hooks/use-calls-surface';

const CAPSULE_HEIGHT = 36;
/** The chosen tab's pill: 3 in from the capsule's top and bottom. */
const PILL_HEIGHT = CAPSULE_HEIGHT - 6;
const PILL_PAD_X = 12;

type PillTabsProps<T extends string> = {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onValueChange: (value: T) => void;
  accessibilityLabel: string;
  /**
   * The capsule's colour class. Default: a card on the Calls page. On a plain
   * page, where a card in light would be the page itself, pass
   * `bg-spaces-surface`.
   */
  capsuleClassName?: string;
};

/**
 * Calls' tabs: labels on a capsule the colour of a card, the chosen one in
 * the accent on a pill that slides between them.
 */
export function PillTabs<T extends string>({
  options,
  value,
  onValueChange,
  accessibilityLabel,
  capsuleClassName,
}: PillTabsProps<T>): ReactElement {
  const { card } = useCallsSurface();
  const accentSoft = useCSSVariable(cssVar('accent-soft')) as string;

  return (
    <View
      className={cn('self-start rounded-full', capsuleClassName ?? card)}
      style={styles.capsule}
    >
      <Tabs.Root value={value} onValueChange={next => onValueChange(next as T)}>
        <Tabs.List
          accessibilityLabel={accessibilityLabel}
          style={styles.list}
          contentContainerStyle={styles.content}
        >
          <Tabs.Indicator style={[styles.pill, { backgroundColor: accentSoft }]} />
          {options.map(option => (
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
  );
}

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
