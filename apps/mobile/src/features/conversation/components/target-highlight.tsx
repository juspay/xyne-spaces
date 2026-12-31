import { useEffect, useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import type { ChatTargetHighlightProps } from '@/src/features/chat/v2/components/chat/chat-renderers';

import { TARGET_HIGHLIGHT_FADE_MS, TARGET_HIGHLIGHT_HOLD_MS } from '../constants/reactions';
import { ConversationPaletteProvider } from './conversation-palette';

const FADE = { duration: TARGET_HIGHLIGHT_FADE_MS, reduceMotion: ReduceMotion.System } as const;

/**
 * The message an Activity or notification tap opened on ("lit: the message
 * you came for"): a warning-soft fill eases in behind the row, holds for
 * `TARGET_HIGHLIGHT_HOLD_MS` and eases out, as Slack's and WhatsApp's do. While
 * it shows, the row's own fills (a folded message's fade, a swiped row) take
 * the same colour, so nothing white shows through it.
 */
export function TargetHighlight({ enabled, children }: ChatTargetHighlightProps): ReactElement {
  const fill = useCSSVariable(cssVar('warning-soft')) as string;
  const opacity = useSharedValue(0);
  const [lit, setLit] = useState(false);

  useEffect(() => {
    if (!enabled) {
      opacity.set(withTiming(0, FADE));
      setLit(false);
      return undefined;
    }
    opacity.set(
      withSequence(withTiming(1, FADE), withDelay(TARGET_HIGHLIGHT_HOLD_MS, withTiming(0, FADE))),
    );
    setLit(true);
    // The row's fills give the colour back once the fill has faded out.
    const timer = setTimeout(
      () => setLit(false),
      TARGET_HIGHLIGHT_HOLD_MS + 2 * TARGET_HIGHLIGHT_FADE_MS,
    );
    return (): void => clearTimeout(timer);
  }, [enabled, opacity]);

  const fillStyle = useAnimatedStyle(() => ({ opacity: opacity.get() }));

  return (
    <View>
      <Animated.View
        pointerEvents='none'
        style={[StyleSheet.absoluteFill, { backgroundColor: fill }, fillStyle]}
      />
      {/* Always the provider, so the highlight going on or off never remounts the row. */}
      <ConversationPaletteProvider rowBackground={lit ? fill : undefined}>
        {children}
      </ConversationPaletteProvider>
    </View>
  );
}
