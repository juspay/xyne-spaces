import * as React from 'react';
import { Toggle as XToggle } from '@xyne/ui/components/toggle';
import { Tooltip } from '../Tooltip';

/**
 * Dashboard Toggle: logic only. The look (variants, sizes, the pressed fill, focus, motion) is the
 * `@xyne/ui` Toggle's, and a look change is made there. On top of it this file keeps:
 *
 * - a controlled `pressed`, with `onPressedChange`: every site owns its state
 * - one accessible `label` for both states; the state is `aria-pressed`, not a label swap
 * - an optional `tooltip`, drawn with the dashboard Tooltip
 * - `track`, written as the same `data-track-*` attributes the global click tracker reads, so a site's
 *   events keep their category, name, label and metadata
 *
 * Sizes are the package's own names (`xs` … `xl`, `icon-xs` … `icon-xl`). Unlike ui/Button there is no
 * one-step size map: the Toggle has no older callers to keep.
 */

interface ToggleTrack {
  category: string;
  name: string;
  /**
   * The event label. For a site whose aria-label used to swap with the state ("Add title" / "Remove
   * title"): pass the old expression so the event label stays what it was. The tracker reads
   * `data-track-label` before the aria-label.
   */
  label?: string;
  /** An object is JSON-encoded; a string is written as it is (sites that already stringify). */
  metadata?: Record<string, unknown> | string;
}

type XToggleProps = React.ComponentProps<typeof XToggle>;
type ToggleSize = NonNullable<XToggleProps['size']>;
type IconSize = Extract<ToggleSize, `icon${string}`>;

/** An icon-only Toggle has no text, so it must carry a label. A text Toggle is named by its text. */
type ToggleNaming =
  | { size: IconSize; label: string }
  | { size?: Exclude<ToggleSize, IconSize> | null; label?: string };

type ToggleProps = Omit<
  XToggleProps,
  'pressed' | 'defaultPressed' | 'onPressedChange' | 'aria-label' | 'aria-pressed' | 'size'
> &
  ToggleNaming & {
    pressed: boolean;
    onPressedChange?: (pressed: boolean) => void;
    /** Hover text. Omit for none. */
    tooltip?: React.ReactNode;
    track?: ToggleTrack;
  };

function trackAttributes(track: ToggleTrack | undefined): Record<string, string> {
  if (!track) return {};
  const attrs: Record<string, string> = {};
  attrs['data-track-category'] = track.category;
  attrs['data-track-name'] = track.name;
  if (track.label !== undefined) attrs['data-track-label'] = track.label;
  if (track.metadata !== undefined) {
    attrs['data-track-metadata'] =
      typeof track.metadata === 'string' ? track.metadata : JSON.stringify(track.metadata);
  }
  return attrs;
}

function Toggle({
  pressed,
  onPressedChange,
  label,
  tooltip,
  track,
  size,
  ...props
}: ToggleProps): React.JSX.Element {
  const toggle = (
    <XToggle
      pressed={pressed}
      onPressedChange={next => onPressedChange?.(next)}
      size={size ?? undefined}
      aria-label={label}
      {...trackAttributes(track)}
      {...props}
    />
  );
  return tooltip ? <Tooltip content={tooltip}>{toggle}</Tooltip> : toggle;
}

export { Toggle };
export type { ToggleProps, ToggleTrack };
