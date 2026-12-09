import { memo, useCallback, type ReactElement } from 'react';

import {
  useChatInputActions,
  useChatInputHandlers,
  useChatInputRichState,
} from '@/src/components/input-composer';
import { FORMAT_BUTTONS } from '@/src/components/input-composer/input-composer-format-button';

import {
  TYPING_BAR_ICON_SIZE,
  TYPING_BAR_TOOL_HIT_SLOP,
  TYPING_BAR_TOOL_SIZE,
} from '../../constants/composer';
import { IconButton } from '../icon-button';

type ComposerFormatButtonProps = {
  config: (typeof FORMAT_BUTTONS)[number];
  activeColor: string;
  inactiveColor: string;
  disabled: boolean;
};

/** One style in the formatting strip, in the active colour while the caret is inside it. */
function ComposerFormatButtonComponent({
  config,
  activeColor,
  inactiveColor,
  disabled,
}: ComposerFormatButtonProps): ReactElement {
  const { styleState } = useChatInputRichState();
  const { inputRef, getSelection } = useChatInputHandlers();
  const { openLinkModal } = useChatInputActions();
  // Every style's state carries `isActive`; the editor's plain value (alignment) and its
  // custom style colours do not.
  const styleEntry = styleState?.[config.activeKey];
  const active = typeof styleEntry === 'object' && 'isActive' in styleEntry && styleEntry.isActive;

  const press = useCallback((): void => {
    const input = inputRef.current;
    if (!input) return;
    config.onPress({ input, selection: getSelection(), openLinkModal });
  }, [config, getSelection, inputRef, openLinkModal]);

  return (
    <IconButton
      label={config.accessibilityLabel}
      size={TYPING_BAR_TOOL_SIZE}
      hitSlop={TYPING_BAR_TOOL_HIT_SLOP}
      selected={active}
      disabled={disabled}
      onPress={press}
    >
      <config.Icon size={TYPING_BAR_ICON_SIZE} color={active ? activeColor : inactiveColor} />
    </IconButton>
  );
}

export const ComposerFormatButton = memo(ComposerFormatButtonComponent);
ComposerFormatButton.displayName = 'ComposerFormatButton';
