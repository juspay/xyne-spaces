import { X } from 'lucide-react-native';
import type { ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';
import { withAlpha } from '@/src/utils/color';

import { SEARCH_HEADER_INSET_X } from '../constants';
import { chipsFor, type SearchFilters } from '../filters';

/** The row under the tabs while any filter is on. */
export const FILTER_CHIPS_HEIGHT = 40;
const CHIP_HEIGHT = 30;
/** The accent at the tabs' indicator alpha, so a chip reads as chosen too. */
const CHIP_ALPHA = 31 / 255;

/** Each filter that is on, in the accent, with a cross that turns it off. */
export function FilterChips({
  filters,
  onFiltersChange,
}: {
  filters: SearchFilters;
  onFiltersChange: (filters: SearchFilters) => void;
}): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  const readMore = useCSSVariable(cssVar('read-more')) as string;
  const background = useCSSVariable(cssVar('background')) as string;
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
          // Solid: the page's colour under the accent tint, so results scrolling
          // past never show through the chip.
          style={[styles.chip, { backgroundColor: background }]}
        >
          <View
            pointerEvents='none'
            style={[styles.tint, { backgroundColor: withAlpha(accent, CHIP_ALPHA) }]}
          />
          <Text numberOfLines={1} className='text-[14px] font-medium text-spaces-read-more'>
            {chip.label}
          </Text>
          <X size={14} color={readMore} strokeWidth={2.5} />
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
  tint: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
});
