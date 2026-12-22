import React from 'react';
import { Switch as XSwitch } from '@xyne/ui/components/switch';
import { globalClickTracker } from '../../services/Analytics/globalClickTracker';
import { cn } from '../../utils/classNames';

export type SwitchVariant = 'default' | 'desk';

type DataAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

/**
 * Dashboard Switch: logic only. The look (size, track, thumb, colours, focus, motion) is the
 * `@xyne/ui` Switch's, and a look change is made there. On top of it this file keeps:
 *
 * - a controlled `checked`, with `onCheckedChange`: every site owns its state
 * - an optional `label`, drawn beside the switch and tied to it through `id`
 * - the analytics event, reported from the change handler (see `report`)
 * - any other `data-*` / `aria-*` prop, passed onto the switch
 */
interface SwitchProps extends Omit<React.AriaAttributes, 'aria-checked'>, DataAttributes {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  id?: string;
  disabled?: boolean;
  /** Accepted so no call site changes; it draws nothing (every switch has the package look). */
  variant?: SwitchVariant;
  /** `sm` is the package's small switch; the default is the package's default. */
  size?: 'default' | 'sm';
  /** Classes for the outer row (switch and label). */
  className?: string;
  /** Override the built-in SWITCH tracking with a caller-specific event. */
  'data-track-category'?: string;
  'data-track-name'?: string;
  /**
   * The event payload. Left out: `{ toChecked }`, the new state, as every switch has always sent.
   * An object is sent exactly as given, with no `toChecked`. `null` sends no payload at all.
   */
  trackMetadata?: Record<string, unknown> | null;
}

// The hidden checkbox inside the package Switch. Marked so the global tracker leaves its change
// alone: the wrapper reports the toggle itself.
const markManaged = (input: HTMLInputElement | null): void => {
  input?.setAttribute('data-track-managed', '');
};

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onCheckedChange,
  label,
  id,
  disabled = false,
  variant: _variant,
  size,
  className,
  trackMetadata,
  'data-track-category': trackCategory,
  'data-track-name': trackName,
  ...rest
}) => {
  const ariaLabel = rest['aria-label'];

  // Only the data-* and aria-* props reach the switch, and never a data-track-* one: the tracker
  // would read it off the page and log a second event. Category and name are used below, and
  // data-track-metadata / data-track-event / data-track-label have never been honoured here.
  const passthrough: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (key.startsWith('data-track-')) continue;
    passthrough[key] = value;
  }

  // The event is byte for byte what the tracker used to read off the old button. Its name comes
  // from the props, in the old order, never from the page (the package gives the switch an
  // automatic id). Its label was the button's own text: the aria-label, else NO_LABEL_FOUND,
  // because the label text sits outside the button. trackManualEvent leaves an undefined label
  // out, so it is passed explicitly.
  const report = (next: boolean): void => {
    const category = trackCategory ?? 'SWITCH';
    const name = trackName ?? id ?? ariaLabel ?? label ?? 'TOGGLE';
    // The tracker has always dropped an event with an empty category or name.
    if (!category || !name) return;
    const payload = trackMetadata === null ? undefined : (trackMetadata ?? { toChecked: next });
    globalClickTracker.trackManualEvent(category, name, ariaLabel || 'NO_LABEL_FOUND', payload);
  };

  return (
    <div className={cn('flex items-center', label ? 'gap-3' : '', className)}>
      <XSwitch
        {...passthrough}
        id={id}
        checked={checked}
        disabled={disabled}
        {...(size ? { size } : {})}
        inputRef={markManaged}
        data-track-managed=''
        onCheckedChange={next => {
          report(next);
          onCheckedChange(next);
        }}
      />
      {label && (
        <label htmlFor={id} className='cursor-pointer select-none text-sm text-foreground'>
          {label}
        </label>
      )}
    </div>
  );
};
