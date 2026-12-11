import type { ReactElement } from 'react';
import { StyleSheet, Text } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Tabs } from '@/src/ui/tabs';
import { cn } from '@/src/utils/cn';

import { SEARCH_HEADER_INSET_X, SEARCH_TABS_HEIGHT } from '../constants';

export type SearchTab = 'all' | 'messages' | 'people' | 'files' | 'tickets';

const TABS: readonly { value: SearchTab; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'messages', label: 'Messages' },
  { value: 'people', label: 'People' },
  { value: 'files', label: 'Files' },
  { value: 'tickets', label: 'Tickets' },
];

const PILL_HEIGHT = 36;

type SearchTabsProps = {
  value: SearchTab;
  onValueChange: (tab: SearchTab) => void;
};

/** What to search: plain labels, the chosen one on a soft pill that slides between them. */
export function SearchTabs({ value, onValueChange }: SearchTabsProps): ReactElement {
  const pill = useCSSVariable(cssVar('surface')) as string;
  return (
    <Tabs.Root value={value} onValueChange={next => onValueChange(next as SearchTab)}>
      <Tabs.List
        accessibilityLabel='What to search'
        style={styles.list}
        contentContainerStyle={styles.content}
      >
        <Tabs.Indicator style={[styles.pill, { backgroundColor: pill }]} />
        {TABS.map(tab => (
          <Tabs.Trigger key={tab.value} value={tab.value} style={styles.trigger}>
            {({ selected }) => (
              <Text
                className={cn(
                  'text-[16px]',
                  selected ? 'text-spaces-foreground' : 'text-spaces-muted',
                )}
              >
                {tab.label}
              </Text>
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 0, height: SEARCH_TABS_HEIGHT },
  content: { alignItems: 'center', paddingHorizontal: SEARCH_HEADER_INSET_X, gap: 2 },
  pill: {
    top: (SEARCH_TABS_HEIGHT - PILL_HEIGHT) / 2,
    height: PILL_HEIGHT,
    borderRadius: 10,
  },
  trigger: { height: PILL_HEIGHT, paddingHorizontal: 14, justifyContent: 'center' },
});
