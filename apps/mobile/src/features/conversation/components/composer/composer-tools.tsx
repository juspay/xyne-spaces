import { AtSign, CaseSensitive, Link2 } from 'lucide-react-native';
import { useCallback, useRef, type ReactElement } from 'react';
import { View, type ViewInstance } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { useChatInputActions, useChatInputHandlers } from '@/src/components/input-composer';

import {
  TYPING_BAR_ICON_SIZE,
  TYPING_BAR_TOOL_GAP,
  TYPING_BAR_TOOL_HIT_SLOP,
  TYPING_BAR_TOOL_SIZE,
  TYPING_BAR_TOOLS_SWAP_MS,
} from '../../constants/composer';
import { useMountAccessibilityFocus } from '../../hooks/use-mount-accessibility-focus';
import { colorOf } from '../../model/token-color';
import { IconButton } from '../icon-button';
import { ComposerEmojiTool } from './composer-emoji-tool';

const ROW_STYLE = { gap: TYPING_BAR_TOOL_GAP } as const;

/**
 * The focused card's tools: Aa (the formatting strip), emoji, a mention and a
 * link. Back from the strip, a screen reader returns to Aa (`focusFormatting`).
 */
export function ComposerTools({
  disabled,
  focusFormatting = false,
}: {
  disabled: boolean;
  focusFormatting?: boolean;
}): ReactElement {
  const { setIsFormattingVisibleState, openLinkModal } = useChatInputActions();
  // The caret is read on press, so moving it doesn't re-render the tools.
  const { inputRef, getSelection } = useChatInputHandlers();
  const color = colorOf(useCSSVariable('--color-spaces-muted'));
  const formattingRef = useRef<ViewInstance>(null);
  useMountAccessibilityFocus(formattingRef, focusFormatting, TYPING_BAR_TOOLS_SWAP_MS);

  const showFormatting = useCallback(
    (): void => setIsFormattingVisibleState(true),
    [setIsFormattingVisibleState],
  );
  // Android's back hides the keyboard but leaves the field focused, tools showing;
  // focusing brings the keyboard back so the name can be typed.
  const mention = useCallback((): void => {
    inputRef.current?.focus();
    inputRef.current?.startMention('@');
  }, [inputRef]);
  const link = useCallback(
    (): void => openLinkModal(getSelection()),
    [getSelection, openLinkModal],
  );

  return (
    <View className='flex-row items-center' style={ROW_STYLE}>
      <IconButton
        ref={formattingRef}
        label='Formatting'
        size={TYPING_BAR_TOOL_SIZE}
        hitSlop={TYPING_BAR_TOOL_HIT_SLOP}
        disabled={disabled}
        onPress={showFormatting}
      >
        <CaseSensitive size={TYPING_BAR_ICON_SIZE} color={color} />
      </IconButton>
      <ComposerEmojiTool color={color} disabled={disabled} />
      <IconButton
        label='Mention someone'
        size={TYPING_BAR_TOOL_SIZE}
        hitSlop={TYPING_BAR_TOOL_HIT_SLOP}
        disabled={disabled}
        onPress={mention}
      >
        <AtSign size={TYPING_BAR_ICON_SIZE} color={color} />
      </IconButton>
      <IconButton
        label='Add link'
        size={TYPING_BAR_TOOL_SIZE}
        hitSlop={TYPING_BAR_TOOL_HIT_SLOP}
        disabled={disabled}
        onPress={link}
      >
        <Link2 size={TYPING_BAR_ICON_SIZE} color={color} />
      </IconButton>
    </View>
  );
}
