import { useEffect, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useUniwind } from 'uniwind';

import type { ChatTargetHighlightProps } from '@/src/features/chat/v2/components/chat/chat-renderers';

import { TARGET_HIGHLIGHT_FADE_MS, TARGET_HIGHLIGHT_FILL } from '../constants/reactions';
import { ConversationPaletteProvider } from './conversation-palette';

const FADE = { duration: TARGET_HIGHLIGHT_FADE_MS, reduceMotion: ReduceMotion.System } as const;

/**
 * The message an Activity or notification tap opened on ("lit: the message
 * you came for"): a steady warm fill behind the row for as long as it
 * is the target, in place of the classic highlight that fades away. The row's
 * own fills (a folded message's fade, a swiped row) take the same colour, so
 * nothing white shows through it.
 */
export function TargetHighlight({ enabled, children }: ChatTargetHighlightProps): ReactElement {
  const { theme } = useUniwind();
  const fill = theme === 'dark' ? TARGET_HIGHLIGHT_FILL.dark : TARGET_HIGHLIGHT_FILL.light;
  const opacity = useSharedValue(0);

  useEffect(() => {
    opacity.set(withTiming(enabled ? 1 : 0, FADE));
  }, [enabled, opacity]);

  const fillStyle = useAnimatedStyle(() => ({ opacity: opacity.get() }));

  return (
    <View>
      <Animated.View
        pointerEvents='none'
        style={[StyleSheet.absoluteFill, { backgroundColor: fill }, fillStyle]}
      />
      {/* Always the provider, so the highlight going on or off never remounts the row. */}
      <ConversationPaletteProvider rowBackground={enabled ? fill : undefined}>
        {children}
      </ConversationPaletteProvider>
    </View>
  );
}
