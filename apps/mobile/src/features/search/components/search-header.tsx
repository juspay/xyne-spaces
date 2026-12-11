import { useNavigation } from 'expo-router';
import { Search, X } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GLASS_BUTTON_SIZE, useGlassColors } from '@/src/ui/glass-button';
import { GlassRim } from '@/src/ui/glass-rim';
import { FiltersGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import { SEARCH_HEADER_HEIGHT, SEARCH_HEADER_INSET_X } from '../constants';

const RADIUS = GLASS_BUTTON_SIZE / 2;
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
  onCancel: () => void;
};

/**
 * The search screen's top row: a glass field, the filters button and Cancel.
 *
 * The keyboard comes up once the screen has finished sliding in, not during
 * the slide, where the keyboard's window and the transition would fight for
 * frames. The text lives here, so typing re-renders the field and nothing
 * else.
 */
export function SearchHeader({
  onQueryChange,
  onOpenFilters,
  onCancel,
}: SearchHeaderProps): ReactElement {
  const navigation = useNavigation<TransitionNavigation>();
  const glass = useGlassColors();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const inputRef = useRef<TextInput>(null);
  const [query, setQuery] = useState('');

  useEffect(
    () =>
      navigation.addListener('transitionEnd', event => {
        if (!event.data.closing) inputRef.current?.focus();
      }),
    [navigation],
  );

  const change = (next: string): void => {
    setQuery(next);
    onQueryChange?.(next);
  };

  const cancel = (): void => {
    Keyboard.dismiss();
    onCancel();
  };

  return (
    <View style={styles.row}>
      <View style={[styles.field, { boxShadow: glass.shadow }]}>
        <View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
          <ChromeBlur variant='bar' color={glass.surface} cornerRadius={RADIUS} />
        </View>
        <GlassRim radius={RADIUS} />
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
          className='text-[16px] text-spaces-foreground'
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
        accessibilityLabel='Filters'
        accessibilityState={{ disabled: !onOpenFilters }}
        disabled={!onOpenFilters}
        onPress={() => {
          void haptics.buttonTap();
          onOpenFilters?.();
        }}
        hitSlop={4}
        style={[styles.filters, !onOpenFilters && styles.disabled]}
      >
        <FiltersGlyph size={ICON_SIZE + 2} color={glass.foreground} />
      </Pressable>

      <Pressable accessibilityRole='button' onPress={cancel} hitSlop={8}>
        <Text className='text-[17px] text-spaces-read-more'>Cancel</Text>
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
    height: GLASS_BUTTON_SIZE,
    borderRadius: RADIUS,
    flexDirection: 'row',
    alignItems: 'center',
  },
  clip: { borderRadius: RADIUS, overflow: 'hidden' },
  searchIcon: { marginLeft: 14, marginRight: 8 },
  input: { flex: 1, minWidth: 0, paddingVertical: 0, paddingRight: 8 },
  clear: { paddingRight: 14, paddingLeft: 4 },
  filters: {
    width: 40,
    height: GLASS_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.35 },
});
