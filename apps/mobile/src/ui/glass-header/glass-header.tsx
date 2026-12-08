import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUniwind } from 'uniwind';

import { EffectSurface } from '@/src/ui/chrome-blur';

import {
  GLASS_HEADER_BACKDROP_EXTRA,
  GLASS_HEADER_BAR_HEIGHT,
  GLASS_HEADER_EDGE_INSET,
  GLASS_HEADER_TINT_ALPHA,
  GLASS_HEADER_TITLE_INSET,
  GLASS_HEADER_TITLE_SIZE,
} from './constants';

const RevealContext = createContext<SharedValue<number> | null>(null);

function useReveal(part: string): SharedValue<number> {
  const reveal = useContext(RevealContext);
  if (!reveal) throw new Error(`GlassHeader.${part} must be inside <GlassHeader>`);
  return reveal;
}

/**
 * How far down the header reaches: the status bar and the bar under it.
 * Pad the scroll content's top by this so it starts below the buttons.
 */
export function useGlassHeaderHeight(): number {
  return useSafeAreaInsets().top + GLASS_HEADER_BAR_HEIGHT;
}

type GlassHeaderProps = {
  /** From `useGlassHeaderReveal`: whether the title and backdrop are in. */
  reveal: SharedValue<number>;
  /** The screen's background, which the backdrop blurs the content into. */
  backgroundColor: string;
  children: ReactNode;
};

/**
 * A header that floats over its screen's scroll content: glass buttons on
 * either side, and a title and a backdrop that come in once the content has
 * scrolled under it. The backdrop is a light blur that fades out towards its
 * bottom edge, so the content softens as it goes under rather than meeting a
 * hard-edged bar.
 *
 * Lay it after the scroll view. On Android the backdrop and the buttons show
 * only what sits in a `BlurTarget`: wrap the scroll view in one, never the header.
 *
 * ```tsx
 * <GlassHeader reveal={reveal} backgroundColor={background}>
 *   <GlassHeader.Leading><GlassIconButton … /></GlassHeader.Leading>
 *   <GlassHeader.Title>Settings</GlassHeader.Title>
 *   <GlassHeader.Trailing><DropdownMenu>…</DropdownMenu></GlassHeader.Trailing>
 * </GlassHeader>
 * ```
 */
function GlassHeaderRoot({ reveal, backgroundColor, children }: GlassHeaderProps): ReactElement {
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const backdropHeight = insets.top + GLASS_HEADER_BAR_HEIGHT + GLASS_HEADER_BACKDROP_EXTRA;

  const backdropAnimatedStyle = useAnimatedStyle(() => ({ opacity: reveal.get() }));

  return (
    <RevealContext.Provider value={reveal}>
      <View pointerEvents='box-none' style={[styles.root, { height: backdropHeight }]}>
        <Animated.View
          pointerEvents='none'
          style={[StyleSheet.absoluteFill, backdropAnimatedStyle]}
        >
          <EffectSurface
            style={StyleSheet.absoluteFill}
            fadeEdge='bottom'
            baseColor={backgroundColor}
            tintColor={backgroundColor}
            tintAlpha={GLASS_HEADER_TINT_ALPHA}
            colorScheme={theme === 'dark' ? 'dark' : 'light'}
          />
        </Animated.View>
        <View pointerEvents='box-none' style={[styles.bar, { marginTop: insets.top }]}>
          {children}
        </View>
      </View>
    </RevealContext.Provider>
  );
}

/** The button or buttons at the start of the bar. */
function GlassHeaderLeading({ children }: { children: ReactNode }): ReactElement {
  return (
    <View pointerEvents='box-none' style={styles.leading}>
      {children}
    </View>
  );
}

/** The button or buttons at the end of the bar. */
function GlassHeaderTrailing({ children }: { children: ReactNode }): ReactElement {
  return (
    <View pointerEvents='box-none' style={styles.trailing}>
      {children}
    </View>
  );
}

type GlassHeaderTitleProps = {
  children: string;
  /**
   * Show the title from the start, not only once the header is revealed: for
   * a screen with no heading of its own in the content to stand in for it.
   */
  alwaysVisible?: boolean;
};

/** The title, centred on the bar. Unless `alwaysVisible`, it shows once the header is revealed. */
function GlassHeaderTitle({
  children,
  alwaysVisible = false,
}: GlassHeaderTitleProps): ReactElement {
  const reveal = useReveal('Title');
  const titleAnimatedStyle = useAnimatedStyle(() => ({
    opacity: alwaysVisible ? 1 : reveal.get(),
  }));

  return (
    <Animated.View pointerEvents='none' style={[styles.title, titleAnimatedStyle]}>
      <Text
        className='font-semibold text-spaces-text-default'
        style={styles.titleText}
        numberOfLines={1}
        accessibilityRole='header'
      >
        {children}
      </Text>
    </Animated.View>
  );
}

export const GlassHeader = Object.assign(GlassHeaderRoot, {
  Leading: GlassHeaderLeading,
  Title: GlassHeaderTitle,
  Trailing: GlassHeaderTrailing,
});

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  bar: {
    height: GLASS_HEADER_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: GLASS_HEADER_EDGE_INSET,
  },
  leading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  trailing: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: GLASS_HEADER_TITLE_INSET,
    right: GLASS_HEADER_TITLE_INSET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: {
    fontSize: GLASS_HEADER_TITLE_SIZE,
  },
});
