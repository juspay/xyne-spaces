import { X } from 'lucide-react-native';
import type { ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

import { SEARCH_HEADER_INSET_X } from '../constants';
import { chipsFor, type SearchFilters } from '../filters';

/** The row under the tabs while any filter is on. */
export const FILTER_CHIPS_HEIGHT = 40;
const CHIP_HEIGHT = 30;

/** Each filter that is on, as a chip with a cross that turns it off. */
export function FilterChips({
  filters,
  onFiltersChange,
}: {
  filters: SearchFilters;
  onFiltersChange: (filters: SearchFilters) => void;
}): ReactElement {
  const muted = useCSSVariable(cssVar('muted')) as string;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps='handled'
      style={styles.row}
      contentContainerStyle={styles.content}
    >
      {chipsFor(filters).map(chip => (
        <Pressable
          key={chip.key}
          accessibilityRole='button'
          accessibilityLabel={`Remove ${chip.label}`}
          onPress={() => {
            void haptics.selection();
            onFiltersChange(chip.remove());
          }}
          // Solid, so results scrolling past never show through the chip.
          className='bg-spaces-surface'
          style={styles.chip}
        >
          <Text
            numberOfLines={1}
            className='text-body-sm font-spaces-medium text-spaces-foreground'
          >
            {chip.label}
          </Text>
          <X size={ICON_SIZE.xs} color={muted} strokeWidth={2.5} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexGrow: 0, height: FILTER_CHIPS_HEIGHT },
  content: { alignItems: 'center', gap: 8, paddingHorizontal: SEARCH_HEADER_INSET_X },
  chip: {
    height: CHIP_HEIGHT,
    borderRadius: CHIP_HEIGHT / 2,
    paddingLeft: 12,
    paddingRight: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 240,
    overflow: 'hidden',
  },
});
