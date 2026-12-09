import { memo, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated';

import { useChatInputPanelState } from '@/src/components/input-composer';

import {
  TYPING_BAR_TOOL_GAP,
  TYPING_BAR_TOOL_GLYPH_INSET,
  TYPING_BAR_TOOL_SIZE,
  TYPING_BAR_TOOLS_SWAP_MS,
  TYPING_BAR_TOOLS_SWAP_SCALE,
  TYPING_BAR_TRAILING_GUTTER,
} from '../../constants/composer';
import { useComposerDictationStatus } from '../../hooks/use-composer-dictation';
import { fadeScaleTransition } from '../fade-scale-transition';
import { toolRowLeading } from '../../model/typing-bar';
import { ComposerFormatStrip } from './composer-format-strip';
import { ComposerTools } from './composer-tools';
import { ComposerTrailing } from './composer-trailing';

const { entering: swapIn, exiting: swapOut } = fadeScaleTransition({
  enterMs: TYPING_BAR_TOOLS_SWAP_MS,
  exitMs: TYPING_BAR_TOOLS_SWAP_MS,
  scale: TYPING_BAR_TOOLS_SWAP_SCALE,
});
// Only a fade as the card opens: the row must not grow while the card does.
const { entering: rowIn } = fadeScaleTransition({
  enterMs: TYPING_BAR_TOOLS_SWAP_MS,
  exitMs: TYPING_BAR_TOOLS_SWAP_MS,
  scale: 1,
});

const styles = StyleSheet.create({
  // A tool's height even while dictation hides the tools, so the card never
  // resizes; mic / Send sit at its bottom, as far from the card's edge as its right.
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    minHeight: TYPING_BAR_TOOL_SIZE,
    gap: TYPING_BAR_TRAILING_GUTTER,
  },
  leading: {
    flex: 1,
    minWidth: 0,
    marginLeft: -TYPING_BAR_TOOL_GLYPH_INSET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: TYPING_BAR_TOOL_GAP,
  },
  swap: { flex: 1, flexDirection: 'row', alignItems: 'center' },
});

/**
 * The focused card's bottom row: the tools or the formatting strip on the
 * left, mic / Send on the right. Aa and the strip's close cross-fade the two;
 * the row fades in as the field takes focus. Dictation takes the row at once:
 * the tools leave without fading, so they never sit under its controls.
 * `leadingTool` ("+") stays first, beside the tools and the strip alike.
 */
function ComposerToolRowComponent({
  disabled,
  leadingTool,
}: {
  disabled: boolean;
  leadingTool?: ReactNode;
}): ReactElement {
  const { isFormattingVisible } = useChatInputPanelState();
  const status = useComposerDictationStatus();
  const leading = toolRowLeading({
    formatting: isFormattingVisible,
    dictating: status === 'listening',
  });
  // What the row showed before, noted during render so the tools know at mount
  // whether they replace the strip.
  const [shown, setShown] = useState({ leading, from: leading });
  if (shown.leading !== leading) setShown({ leading, from: shown.leading });
  const backFromFormatting = shown.from === 'formatting' && leading === 'tools';

  return (
    <Animated.View entering={rowIn} style={styles.row}>
      <View style={styles.leading}>
        {leading === 'none' ? null : leadingTool}
        {/* Keyed on whether anything shows, so going to dictation unmounts this config and skips the swap's exit. */}
        <LayoutAnimationConfig key={leading === 'none' ? 'none' : 'some'} skipEntering skipExiting>
          {leading === 'none' ? null : (
            <Animated.View key={leading} entering={swapIn} exiting={swapOut} style={styles.swap}>
              {leading === 'formatting' ? (
                <ComposerFormatStrip disabled={disabled} />
              ) : (
                <ComposerTools disabled={disabled} focusFormatting={backFromFormatting} />
              )}
            </Animated.View>
          )}
        </LayoutAnimationConfig>
      </View>
      <ComposerTrailing disabled={disabled} hang={false} />
    </Animated.View>
  );
}

export const ComposerToolRow = memo(ComposerToolRowComponent);
ComposerToolRow.displayName = 'ComposerToolRow';
