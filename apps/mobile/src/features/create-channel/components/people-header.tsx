import { useValue } from '@legendapp/state/react';
import { useRouter } from 'expo-router';
import { ChevronLeft, Search, X } from 'lucide-react-native';
import { useRef, type ReactElement } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import Animated, {
  Easing,
  LayoutAnimationConfig,
  useAnimatedStyle,
  withTiming,
  type SharedValue,
  type WithTimingConfig,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { SCREEN_HEADER_BAR_HEIGHT } from '@/src/features/screen-header';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { RollingCount } from '@/src/ui/rolling-count';
import { haptics } from '@/src/utils/haptics';

import { createChannelDraft$, removeLastPerson } from '../state/draft-store';
import { CHIP_HEIGHT, SelectedChip } from './selected-chip';

const SUBTITLE_SIZE = 13;
const SEARCH_HEIGHT = 40;
const SEARCH_BOTTOM = 12;
const CHIP_GAP = 8;
const CHIPS_INSET = 16;
const CHIPS_TOP = 2;
const CHIPS_BOTTOM = CHIP_GAP + 2;
/** Three rows of chips; past that they scroll inside the header. */
export const CHIPS_MAX_HEIGHT = CHIP_HEIGHT * 3 + CHIP_GAP * 2 + CHIPS_TOP + CHIPS_BOTTOM;

/** The header's growth as chips come and go: quick off the mark, settling softly. */
const HEADER_TIMING = {
  duration: 350,
  easing: Easing.out(Easing.poly(5)),
} satisfies WithTimingConfig;

/**
 * How far down the header reaches with no chips: the status bar, the title
 * row and the search field. The chips add their height on top.
 */
export function usePeopleHeaderBaseHeight(): number {
  return useSafeAreaInsets().top + SCREEN_HEADER_BAR_HEIGHT + SEARCH_HEIGHT + SEARCH_BOTTOM;
}

type PeopleHeaderProps = {
  /** The chips' shown height, animated here; the list follows it. */
  chipsHeight: SharedValue<number>;
  query: string;
  onChangeQuery: (query: string) => void;
};

/**
 * The people screen's header: back, the title and how many are picked, the
 * picked people as chips, and the search field.
 *
 * Floats frosted over the list. As chips wrap onto a new row or a row
 * empties, it grows or shrinks smoothly with `chipsHeight`, on the UI thread.
 *
 * Touches go by where a view is laid out, not where a transform draws it, so
 * what takes touches is laid out where it is seen: the header's own height
 * and the search field's top follow the chips. The blurred backdrop, which
 * only shows, slides instead, so the blur is never resized frame by frame.
 */
export function PeopleHeader({
  chipsHeight,
  query,
  onChangeQuery,
}: PeopleHeaderProps): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const background = useCSSVariable(cssVar('background')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const order = useValue(createChannelDraft$.order);
  const baseHeight = usePeopleHeaderBaseHeight();
  const fullHeight = baseHeight + CHIPS_MAX_HEIGHT;

  const chipsScrollRef = useRef<ScrollView>(null);
  const lastContentHeight = useRef(0);

  const onChipsLayout = (event: LayoutChangeEvent): void => {
    const height = event.nativeEvent.layout.height;
    chipsHeight.set(withTiming(Math.min(height, CHIPS_MAX_HEIGHT), HEADER_TIMING));
    // A new row past the cap: bring it into view, where the new chip is.
    if (height > lastContentHeight.current && height > CHIPS_MAX_HEIGHT) {
      chipsScrollRef.current?.scrollToEnd({ animated: true });
    }
    lastContentHeight.current = height;
  };

  // Drawn at full height and slid up by what the chips don't use, so its
  // bottom edge follows them without the blur being resized every frame.
  const backdropAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: chipsHeight.get() - CHIPS_MAX_HEIGHT }],
  }));
  // Laid out, not translated: these two take touches. One view each, for the
  // 350ms the header moves.
  const rootAnimatedStyle = useAnimatedStyle(() => ({
    height: baseHeight + chipsHeight.get(),
  }));
  const searchAnimatedStyle = useAnimatedStyle(() => ({
    top: insets.top + SCREEN_HEADER_BAR_HEIGHT + chipsHeight.get(),
  }));

  const count = order.length;

  return (
    // Takes the touches on its area, so none reach the rows under it.
    <Animated.View style={[styles.root, rootAnimatedStyle]}>
      <Animated.View
        pointerEvents='none'
        style={[styles.backdrop, { height: fullHeight }, backdropAnimatedStyle]}
      >
        <ChromeBlur variant='header' color={background} />
      </Animated.View>

      <View pointerEvents='box-none' style={[styles.bar, { marginTop: insets.top }]}>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Back'
          hitSlop={10}
          onPress={() => {
            void haptics.buttonTap();
            router.back();
          }}
          className='h-10 w-10 items-center justify-center active:opacity-60'
        >
          <ChevronLeft size={26} color={foreground} strokeWidth={2.2} />
        </Pressable>
        <View style={styles.titles}>
          <Text
            accessibilityRole='header'
            numberOfLines={1}
            className='text-[20px] font-semibold text-spaces-foreground'
          >
            New channel
          </Text>
          {count === 0 ? (
            <Text numberOfLines={1} style={[styles.subtitle, { color: muted }]}>
              Add people
            </Text>
          ) : (
            // The count rolls the digits that change; the word stays put.
            <View accessible accessibilityLabel={`${count} selected`} style={styles.selectedLine}>
              {/* Not accessible itself: the line around it reads "N selected". */}
              <RollingCount
                count={count}
                accessible={false}
                style={[styles.subtitle, { color: muted }]}
              />
              <Text numberOfLines={1} style={[styles.subtitle, { color: muted }]}>
                {' selected'}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Sized by its chips, up to three rows; then they scroll. */}
      <ScrollView
        ref={chipsScrollRef}
        style={styles.chipsScroller}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
      >
        {/*
         * Chips animate as they are picked, not when the screen opens or
         * closes. One child, the row itself: given several, the config wraps
         * each in its own config, and the first chip would be remounted —
         * popping in again — when the second arrives.
         */}
        <LayoutAnimationConfig skipEntering skipExiting>
          <View
            onLayout={onChipsLayout}
            style={[styles.chips, count > 0 ? styles.chipsFilled : null]}
          >
            {order.map(id => (
              <SelectedChip key={id} id={id} />
            ))}
          </View>
        </LayoutAnimationConfig>
      </ScrollView>

      <Animated.View style={[styles.searchDock, searchAnimatedStyle]}>
        <SearchField query={query} onChangeQuery={onChangeQuery} />
      </Animated.View>
    </Animated.View>
  );
}

type SearchFieldProps = {
  query: string;
  onChangeQuery: (query: string) => void;
};

/** "Who would you like to add?" Backspace in it while empty removes the last chip. */
function SearchField({ query, onChangeQuery }: SearchFieldProps): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const muted = useCSSVariable(cssVar('muted')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const highlight = useCSSVariable(cssVar('highlight')) as string;

  return (
    <View style={[styles.search, { backgroundColor: highlight }]}>
      <Search size={18} color={muted} strokeWidth={2} />
      <TextInput
        value={query}
        onChangeText={onChangeQuery}
        onKeyPress={event => {
          if (event.nativeEvent.key === 'Backspace' && query.length === 0) {
            void haptics.selection();
            removeLastPerson();
          }
        }}
        placeholder='Who would you like to add?'
        placeholderTextColor={muted}
        selectionColor={accent}
        cursorColor={accent}
        autoCapitalize='none'
        autoCorrect={false}
        returnKeyType='search'
        submitBehavior='blurAndSubmit'
        accessibilityLabel='Search people'
        style={[styles.searchInput, { color: foreground }]}
      />
      {query.length > 0 ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel='Clear search'
          hitSlop={8}
          onPress={() => onChangeQuery('')}
        >
          <X size={18} color={muted} strokeWidth={2} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    // The backdrop reaches past the bottom while the header shrinks.
    overflow: 'visible',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  bar: {
    height: SCREEN_HEADER_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 8,
    paddingRight: CHIPS_INSET,
  },
  titles: {
    flex: 1,
    marginLeft: 8,
  },
  subtitle: {
    fontSize: SUBTITLE_SIZE,
  },
  selectedLine: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  chipsScroller: {
    flexGrow: 0,
    maxHeight: CHIPS_MAX_HEIGHT,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: CHIP_GAP,
    paddingHorizontal: CHIPS_INSET,
  },
  chipsFilled: {
    paddingTop: CHIPS_TOP,
    paddingBottom: CHIPS_BOTTOM,
  },
  searchDock: {
    position: 'absolute',
    left: CHIPS_INSET,
    right: CHIPS_INSET,
  },
  search: {
    height: SEARCH_HEIGHT,
    borderRadius: SEARCH_HEIGHT / 2,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    paddingVertical: 0,
  },
});
