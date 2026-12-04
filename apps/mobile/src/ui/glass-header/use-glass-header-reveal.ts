import { useCallback } from 'react';
import {
  useAnimatedScrollHandler,
  useSharedValue,
  withTiming,
  type ScrollHandlerProcessed,
  type SharedValue,
} from 'react-native-reanimated';

import { GLASS_HEADER_REVEAL } from './constants';

export type GlassHeaderReveal = {
  /** 0 → 1 as the header's title and backdrop come in. Hand it to `GlassHeader`. */
  reveal: SharedValue<number>;
  /** Put on the screen's Reanimated scroll view (`Animated.ScrollView`, `AnimatedLegendList`). */
  onScroll: ScrollHandlerProcessed<Record<string, unknown>>;
  /**
   * The scroll offset past which the header shows its title: usually where the
   * content's own heading has gone under the bar. Call it from that heading's
   * `onLayout`.
   */
  setRevealOffset: (offset: number) => void;
};

/**
 * Drives a `GlassHeader` from a scroll view.
 *
 * The header doesn't follow the scroll pixel by pixel. It has two states, and
 * crossing the offset eases it from one to the other. The crossing is checked
 * in the scroll handler itself, on the UI thread, so scrolling renders nothing.
 */
export function useGlassHeaderReveal(
  /** Where to reveal before any `setRevealOffset`: 0 reveals as soon as the content moves. */
  initialOffset = Number.POSITIVE_INFINITY,
): GlassHeaderReveal {
  const reveal = useSharedValue(0);
  const revealOffset = useSharedValue(initialOffset);
  const isRevealed = useSharedValue(false);

  const onScroll = useAnimatedScrollHandler({
    onScroll: event => {
      const past = event.contentOffset.y > revealOffset.get();
      if (past === isRevealed.get()) return;
      isRevealed.set(past);
      reveal.set(withTiming(past ? 1 : 0, GLASS_HEADER_REVEAL));
    },
  });

  const setRevealOffset = useCallback(
    (offset: number) => {
      revealOffset.set(offset);
    },
    [revealOffset],
  );

  return { reveal, onScroll, setRevealOffset };
}
