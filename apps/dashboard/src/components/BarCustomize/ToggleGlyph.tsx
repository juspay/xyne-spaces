import type { ReactElement } from 'react';
import { cn } from '../../utils/classNames';

/**
 * A switch drawn as a picture, for rows where the row itself is the control.
 *
 * Those rows carry `role="switch"` on their own button, so a real `ui/Switch`
 * here would nest a switch inside a button. This mirrors the `@xyne/ui` Switch
 * (same size, track, thumb and travel, in its default and small sizes) and holds
 * no semantics of its own: the button it sits in announces the state. When the
 * package Switch changes its look, change this to match.
 */
export const ToggleGlyph = ({
  checked,
  size = 'default',
}: {
  checked: boolean;
  size?: 'default' | 'sm';
}): ReactElement => (
  <span
    aria-hidden='true'
    data-size={size}
    data-checked={checked ? '' : undefined}
    data-unchecked={checked ? undefined : ''}
    className={cn(
      'group/glyph relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-colors',
      'data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px]',
      'data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80',
    )}
  >
    <span
      className={cn(
        'pointer-events-none block rounded-full bg-background ring-0 transition-transform',
        'group-data-[size=default]/glyph:size-4 group-data-[size=sm]/glyph:size-3',
        'group-data-checked/glyph:translate-x-[calc(100%-2px)] group-data-unchecked/glyph:translate-x-0',
        'dark:group-data-checked/glyph:bg-primary-foreground dark:group-data-unchecked/glyph:bg-foreground',
      )}
    />
  </span>
);
