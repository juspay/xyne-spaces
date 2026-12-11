import type { ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GlassRim } from '@/src/ui/glass-rim';
import { Tabs } from '@/src/ui/tabs';
import { cn } from '@/src/utils/cn';
import { withAlpha } from '@/src/utils/color';

import {
  SEARCH_HEADER_INSET_X,
  SEARCH_TABS_GAP_ABOVE,
  SEARCH_TABS_GAP_BELOW,
  SEARCH_TABS_PILL_HEIGHT,
} from '../constants';
import {
  SEARCH_GLASS_RIM_BOTTOM,
  SEARCH_GLASS_RIM_TOP,
  useSearchGlass,
} from '../hooks/use-search-glass';

export type SearchTab = 'messages' | 'channels' | 'people' | 'files' | 'tickets';

const TABS: readonly { value: SearchTab; label: string }[] = [
  { value: 'messages', label: 'Messages' },
  { value: 'channels', label: 'Channels' },
  { value: 'people', label: 'People' },
  { value: 'files', label: 'Files' },
  { value: 'tickets', label: 'Tickets' },
];

const CAPSULE_RADIUS = SEARCH_TABS_PILL_HEIGHT / 2;
/**
 * The chosen tab's pill: 4 in from the capsule's top and bottom, and 14
 * either side of its label, Telegram's proportions at this height.
 */
const PILL_HEIGHT = SEARCH_TABS_PILL_HEIGHT - 8;
const PILL_RADIUS = PILL_HEIGHT / 2;
const PILL_PAD_X = 14;
/** Labels sit 32 apart: the pills' padding either side, and this between. */
const TAB_GAP = 32 - PILL_PAD_X * 2;
/** The accent at Telegram's indicator alpha, 31 of 255. */
const PILL_ALPHA = 31 / 255;

type SearchTabsProps = {
  value: SearchTab;
  onValueChange: (tab: SearchTab) => void;
};

/**
 * What to search, on a glass capsule like the field's: the labels scroll
 * inside it, the chosen one in the accent on a faint accent pill that slides
 * between them.
 */
export function SearchTabs({ value, onValueChange }: SearchTabsProps): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  const glass = useSearchGlass();
  return (
    <View style={styles.row}>
      <View style={[styles.capsule, { boxShadow: glass.shadow }]}>
        <View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
          <ChromeBlur variant='bar' color={glass.fill} cornerRadius={CAPSULE_RADIUS} />
        </View>
        <GlassRim
          radius={CAPSULE_RADIUS}
          topShift={SEARCH_GLASS_RIM_TOP}
          bottomShift={SEARCH_GLASS_RIM_BOTTOM}
          topColor={glass.rimTop}
          bottomColor={glass.rimBottom}
        />
        <Tabs.Root value={value} onValueChange={next => onValueChange(next as SearchTab)}>
          <Tabs.List
            accessibilityLabel='What to search'
            style={styles.list}
            contentContainerStyle={styles.content}
          >
            <Tabs.Indicator
              style={[styles.pill, { backgroundColor: withAlpha(accent, PILL_ALPHA) }]}
            />
            {TABS.map(tab => (
              <Tabs.Trigger key={tab.value} value={tab.value} style={styles.trigger}>
                {({ selected }) => (
                  <Text
                    className={cn(
                      'text-[14px] font-medium',
                      selected ? 'text-spaces-read-more' : 'text-spaces-muted',
                    )}
                  >
                    {tab.label}
                  </Text>
                )}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs.Root>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingTop: SEARCH_TABS_GAP_ABOVE,
    paddingBottom: SEARCH_TABS_GAP_BELOW,
    paddingHorizontal: SEARCH_HEADER_INSET_X,
  },
  capsule: { height: SEARCH_TABS_PILL_HEIGHT, borderRadius: CAPSULE_RADIUS },
  clip: { borderRadius: CAPSULE_RADIUS, overflow: 'hidden' },
  // Clipped to the capsule, so labels scrolling past its ends go under its edge.
  list: {
    flexGrow: 0,
    height: SEARCH_TABS_PILL_HEIGHT,
    borderRadius: CAPSULE_RADIUS,
    overflow: 'hidden',
  },
  // At least the capsule's width: when the tabs fit, each grows by an equal share
  // of what's left, and its pill with it.
  content: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 4, gap: TAB_GAP },
  pill: {
    top: (SEARCH_TABS_PILL_HEIGHT - PILL_HEIGHT) / 2,
    height: PILL_HEIGHT,
    borderRadius: PILL_RADIUS,
  },
  trigger: {
    flexGrow: 1,
    height: PILL_HEIGHT,
    paddingHorizontal: PILL_PAD_X,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
