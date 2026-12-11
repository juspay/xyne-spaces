import { useNavigation } from 'expo-router';
import { Search, X } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { useGlassColors } from '@/src/ui/glass-button';
import { GlassRim } from '@/src/ui/glass-rim';
import { FiltersGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import { SEARCH_FIELD_HEIGHT, SEARCH_HEADER_HEIGHT, SEARCH_HEADER_INSET_X } from '../constants';
import {
  SEARCH_GLASS_RIM_BOTTOM,
  SEARCH_GLASS_RIM_TOP,
  useSearchGlass,
} from '../hooks/use-search-glass';

const RADIUS = SEARCH_FIELD_HEIGHT / 2;
const ICON_SIZE = 20;
const CLEAR_SIZE = 18;

/** Only the push-transition event the header listens to. */
type TransitionNavigation = {
  addListener: (
    type: 'transitionEnd',
    listener: (event: { data: { closing: boolean } }) => void,
  ) => () => void;
};

type SearchHeaderProps = {
  /** Every change to the text, as it is typed. */
  onQueryChange?: (query: string) => void;
  /** Opens the filters; without it the button shows but does nothing. */
  onOpenFilters?: () => void;
  /** How many filters are on: the button turns accent and shows it. */
  filterCount?: number;
};

/**
 * The search screen's top row: a glass field across the width, and the
 * filters button at its end. Leaving is the back gesture or button.
 *
 * The keyboard comes up once the screen has finished sliding in, not during
 * the slide, where the keyboard's window and the transition would fight for
 * frames. The text lives here, so typing re-renders the field and nothing
 * else.
 */
export function SearchHeader({
  onQueryChange,
  onOpenFilters,
  filterCount = 0,
}: SearchHeaderProps): ReactElement {
  const navigation = useNavigation<TransitionNavigation>();
  const glass = useGlassColors();
  const searchGlass = useSearchGlass();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const inputRef = useRef<TextInput>(null);
  const [query, setQuery] = useState('');

  // Only the first time: coming back from a result fires this again, and the
  // results should stay in view rather than go under the keyboard.
  const focusedOnArrival = useRef(false);
  useEffect(
    () =>
      navigation.addListener('transitionEnd', event => {
        if (event.data.closing || focusedOnArrival.current) return;
        focusedOnArrival.current = true;
        inputRef.current?.focus();
      }),
    [navigation],
  );

  const change = (next: string): void => {
    setQuery(next);
    onQueryChange?.(next);
  };

  return (
    <View style={styles.row}>
      <View style={[styles.field, { boxShadow: searchGlass.shadow }]}>
        <View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
          <ChromeBlur variant='bar' color={searchGlass.fill} cornerRadius={RADIUS} />
        </View>
        <GlassRim
          radius={RADIUS}
          topShift={SEARCH_GLASS_RIM_TOP}
          bottomShift={SEARCH_GLASS_RIM_BOTTOM}
          topColor={searchGlass.rimTop}
          bottomColor={searchGlass.rimBottom}
        />
        <Search size={ICON_SIZE} color={muted} strokeWidth={2} style={styles.searchIcon} />
        <TextInput
          ref={inputRef}
          value={query}
          onChangeText={change}
          placeholder='Search everything…'
          placeholderTextColor={muted}
          autoCorrect={false}
          autoCapitalize='none'
          returnKeyType='search'
          accessibilityLabel='Search'
          className='text-[15px] text-spaces-foreground'
          style={styles.input}
        />
        {query.length > 0 ? (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Clear search'
            onPress={() => {
              change('');
              inputRef.current?.focus();
            }}
            hitSlop={8}
            style={styles.clear}
          >
            <X size={CLEAR_SIZE} color={muted} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>

      <Pressable
        accessibilityRole='button'
        accessibilityLabel={filterCount > 0 ? `Filters, ${filterCount} on` : 'Filters'}
        accessibilityState={{ disabled: !onOpenFilters }}
        disabled={!onOpenFilters}
        onPress={() => {
          void haptics.buttonTap();
          onOpenFilters?.();
        }}
        hitSlop={4}
        style={[styles.filters, !onOpenFilters && styles.disabled]}
      >
        <FiltersGlyph size={ICON_SIZE + 2} color={filterCount > 0 ? accent : glass.foreground} />
        {filterCount > 0 ? (
          <View style={[styles.badge, { backgroundColor: accent }]}>
            <Text className='text-[11px] font-semibold text-spaces-accent-foreground'>
              {filterCount}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    height: SEARCH_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SEARCH_HEADER_INSET_X,
    gap: 8,
  },
  field: {
    flex: 1,
    minWidth: 0,
    height: SEARCH_FIELD_HEIGHT,
    borderRadius: RADIUS,
    flexDirection: 'row',
    alignItems: 'center',
  },
  clip: { borderRadius: RADIUS, overflow: 'hidden' },
  searchIcon: { marginLeft: 12, marginRight: 8 },
  input: { flex: 1, minWidth: 0, paddingVertical: 0, paddingRight: 8 },
  clear: { paddingRight: 12, paddingLeft: 4 },
  filters: {
    width: 40,
    height: SEARCH_FIELD_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.35 },
  badge: {
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
