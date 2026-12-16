import { useRouter } from 'expo-router';
import { ChevronLeft, Search, X } from 'lucide-react-native';
import { useEffect, useRef, type ReactElement } from 'react';
import {
  BackHandler,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, TEXT_STEPS, cssVar } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GLASS_BUTTON_SIZE, GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader } from '@/src/ui/glass-header';
import { GLASS_HEADER_BAR_HEIGHT, GLASS_HEADER_EDGE_INSET } from '@/src/ui/glass-header/constants';
import { GlassRim } from '@/src/ui/glass-rim';
import { haptics } from '@/src/utils/haptics';

/** The search button opens into a field: out over this long, back a little quicker. */
const OPEN = { duration: DURATION.slow, easing: Easing.bezier(0.23, 1, 0.32, 1) } as const;
const CLOSE = { duration: DURATION.normal, easing: Easing.bezier(0.23, 1, 0.32, 1) } as const;
/** The field keeps this much room from back. */
const FIELD_GAP = 8;
const RADIUS = GLASS_BUTTON_SIZE / 2;

type SearchHeaderProps = {
  title: string;
  placeholder: string;
  /** From `useGlassHeaderReveal`: the backdrop comes in once the list moves. */
  reveal: SharedValue<number>;
  backgroundColor: string;
  query: string;
  onQueryChange: (query: string) => void;
  searching: boolean;
  onSearchingChange: (searching: boolean) => void;
};

/**
 * A list screen's header: back, the title, and a search button. The button's
 * glass stretches out to the left into a field that takes the bar beside
 * back, the title fading as it comes; back, or the system's back, then
 * closes the search before it leaves the screen.
 */
export function SearchHeader({
  title,
  placeholder,
  reveal,
  backgroundColor,
  query,
  onQueryChange,
  searching,
  onSearchingChange,
}: SearchHeaderProps): ReactElement {
  const router = useRouter();
  const glass = useGlassColors();
  const muted = useCSSVariable(cssVar('muted')) as string;
  const { width } = useWindowDimensions();
  const inputRef = useRef<TextInputInstance>(null);
  const progress = useSharedValue(0);
  const openWidth = width - GLASS_HEADER_EDGE_INSET * 2 - GLASS_BUTTON_SIZE - FIELD_GAP;

  const open = (): void => {
    void haptics.buttonTap();
    progress.set(withTiming(1, OPEN));
    onSearchingChange(true);
    inputRef.current?.focus();
  };
  const close = (): void => {
    inputRef.current?.blur();
    progress.set(withTiming(0, CLOSE));
    onQueryChange('');
    onSearchingChange(false);
  };
  // A ref, so the back handler below is subscribed once per search.
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!searching) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      closeRef.current();
      return true;
    });
    return (): void => subscription.remove();
  }, [searching]);

  const capsuleAnimatedStyle = useAnimatedStyle(() => ({
    width: GLASS_BUTTON_SIZE + (openWidth - GLASS_BUTTON_SIZE) * progress.get(),
  }));
  // The field's text comes in once there is room for it.
  const fieldAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.min(Math.max((progress.get() - 0.35) / 0.65, 0), 1),
  }));
  const titleAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.max(1 - progress.get() * 2.5, 0),
  }));

  return (
    <GlassHeader reveal={reveal} backgroundColor={backgroundColor}>
      <GlassHeader.Leading>
        <GlassIconButton
          accessibilityLabel={searching ? 'Close search' : 'Back'}
          onPress={() => (searching ? close() : router.back())}
        >
          <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
        </GlassIconButton>
      </GlassHeader.Leading>
      <Animated.View pointerEvents='none' style={[StyleSheet.absoluteFill, titleAnimatedStyle]}>
        <GlassHeader.Title alwaysVisible>{title}</GlassHeader.Title>
      </Animated.View>

      <Animated.View style={[styles.capsule, { boxShadow: glass.shadow }, capsuleAnimatedStyle]}>
        <View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
          <ChromeBlur variant='bar' color={glass.surface} cornerRadius={RADIUS} />
        </View>
        <GlassRim radius={RADIUS} />
        <View style={styles.row}>
          <Pressable
            accessibilityRole={searching ? undefined : 'button'}
            accessibilityLabel={searching ? undefined : `Search ${title.toLowerCase()}`}
            disabled={searching}
            onPress={open}
            hitSlop={4}
            style={styles.iconSlot}
          >
            <Search
              size={ICON_SIZE.md}
              color={searching ? muted : glass.foreground}
              strokeWidth={2.2}
            />
          </Pressable>
          <Animated.View
            pointerEvents={searching ? 'auto' : 'none'}
            style={[styles.field, fieldAnimatedStyle]}
          >
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={onQueryChange}
              placeholder={placeholder}
              placeholderTextColor={muted}
              autoCorrect={false}
              autoCapitalize='none'
              returnKeyType='search'
              className='text-spaces-foreground'
              style={styles.input}
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityRole='button'
                accessibilityLabel='Clear search'
                onPress={() => onQueryChange('')}
                hitSlop={8}
                style={styles.clear}
              >
                <X size={ICON_SIZE.md} color={muted} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </Animated.View>
        </View>
      </Animated.View>
    </GlassHeader>
  );
}

const styles = StyleSheet.create({
  // Where the trailing button sits, growing from its right edge.
  capsule: {
    position: 'absolute',
    top: (GLASS_HEADER_BAR_HEIGHT - GLASS_BUTTON_SIZE) / 2,
    right: GLASS_HEADER_EDGE_INSET,
    height: GLASS_BUTTON_SIZE,
    borderRadius: RADIUS,
  },
  clip: { borderRadius: RADIUS, overflow: 'hidden' },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  iconSlot: {
    width: GLASS_BUTTON_SIZE,
    height: GLASS_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  // Body text without its line height, which would push a one-line iOS field's words off centre.
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 0,
    paddingRight: 8,
    fontSize: TEXT_STEPS.body.size,
    letterSpacing: TEXT_STEPS.body.letterSpacing,
  },
  clear: { paddingRight: 14, paddingLeft: 4 },
});
