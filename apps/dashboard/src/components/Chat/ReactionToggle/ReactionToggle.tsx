import type * as React from 'react';
import { Toggle } from '../../ui/Toggle';

/**
 * A message's reaction chip (emoji and count): logic only. The look is the `@xyne/ui` Toggle's `reaction`
 * variant at `xs`. On top of ui/Toggle this keeps what the chip did before it moved onto the package:
 *
 * - `reacted` is the pressed state, so the chip carries `aria-pressed`
 * - `readOnly` disables it, and a click never reaches `onToggle`
 * - a click never bubbles to the message row (which would open the thread or select the message)
 *
 * Everything else (`data-testid`, `track`, touch handlers, the props a wrapping Tooltip injects) passes
 * through to the button. A wrapping Tooltip injects its own `onClick`, so an incoming `onClick` runs first and
 * the toggle still happens.
 */
type ReactionToggleProps = Omit<
  React.ComponentProps<typeof Toggle>,
  'variant' | 'size' | 'pressed' | 'onPressedChange' | 'disabled' | 'label'
> & {
  reacted: boolean;
  readOnly?: boolean;
  onToggle: () => void;
};

function ReactionToggle({
  reacted,
  readOnly = false,
  onToggle,
  onClick,
  ...props
}: ReactionToggleProps): React.JSX.Element {
  return (
    <Toggle
      {...props}
      variant='reaction'
      size='xs'
      pressed={reacted}
      disabled={readOnly}
      onClick={event => {
        onClick?.(event);
        event.stopPropagation();
        if (!readOnly) onToggle();
      }}
    />
  );
}

export { ReactionToggle };
export type { ReactionToggleProps };
