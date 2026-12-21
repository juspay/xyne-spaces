import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Button as XButton, buttonVariants as xButtonVariants } from '@xyne/ui/components/button';
import { type EventProperties } from '../../../services/Analytics/posthogService';

/**
 * Dashboard Button: logic only. The look (variants, sizes, corners, colours) is the `@xyne/ui` Button's,
 * and a look change is made there. This file keeps the dashboard's own API on top of it:
 *
 * - the dashboard size names (`default` 36px, `sm` 32px, `lg` 40px, `icon*`, `inline`) mapped to the package's
 * - `loading` and `trackAction` (a pending spinner that blocks double submits)
 * - `trackId` / `trackProps` as PostHog capture attributes
 * - the icon-only accessible-name typing
 * - `asChild`, as the package's `render`
 */

/** Convert tracking metadata into PostHog-native capture attributes. */
function buildCaptureAttributes(
  trackId: string | undefined,
  trackProps: EventProperties | undefined,
): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (trackId && trackId.trim() !== '') {
    attrs['data-ph-capture-attribute-track-id'] = trackId;
  }
  if (trackProps) {
    for (const [key, value] of Object.entries(trackProps)) {
      if (value !== undefined && value !== null) {
        attrs[`data-ph-capture-attribute-${key}`] =
          typeof value === 'object' ? JSON.stringify(value) : String(value);
      }
    }
  }
  return attrs;
}

type ButtonVariant = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
type ButtonSize = 'default' | 'sm' | 'lg' | 'icon' | 'iconSm' | 'iconLg' | 'inline';
type IconButtonSize = 'icon' | 'iconSm' | 'iconLg';
type PackageSize = NonNullable<Parameters<typeof xButtonVariants>[0]>['size'];

/**
 * The dashboard's size names are one step off the package's (dashboard `sm` is 32px = package `default`).
 * `inline` is the package's own size: no height or padding, and the text size and weight of its context.
 */
const SIZE_MAP: Record<ButtonSize, PackageSize> = {
  default: 'lg',
  sm: 'default',
  lg: 'xl',
  icon: 'icon-lg',
  iconSm: 'icon',
  iconLg: 'icon-xl',
  inline: 'inline',
};

/** Icon-sized buttons have no visible text, so they must carry a name (an `asChild` button is exempt). */
type AccessibleName =
  | Required<Pick<React.AriaAttributes, 'aria-label'>>
  | Required<Pick<React.AriaAttributes, 'aria-labelledby'>>
  | { title: string };

type ButtonSizing =
  | { asChild: true; size?: ButtonSize | null }
  | { asChild?: false; size?: Exclude<ButtonSize, IconButtonSize> | null }
  | ({ asChild?: false; size: ButtonSize } & AccessibleName);

interface ButtonExtraProps {
  variant?: ButtonVariant | null;
  loading?: boolean;
  /**
   * Stable id describing this button's PURPOSE (e.g. `send_message`,
   * `delete_channel`). Surfaced to PostHog autocapture as the
   * `data-ph-capture-attribute-track-id` element attribute so the autocaptured
   * click carries a readable, queryable purpose.
   */
  trackId?: string;
  /**
   * The action this button performs. When provided, the Button runs it and shows
   * a loading spinner while it is pending, blocking double-submits. Sync or
   * async; thrown errors are swallowed so a failing action never leaves the
   * button stuck spinning — the action itself is responsible for user-facing
   * error handling (e.g. toasts). `onClick`, if also supplied, still runs first.
   * Note: `trackAction` may be awaited, so read `event.currentTarget` before the
   * first `await` — React nulls it once the handler returns.
   */
  trackAction?: (event: React.MouseEvent<HTMLButtonElement>) => void | Promise<void>;
  /**
   * Extra metadata surfaced to PostHog autocapture as
   * `data-ph-capture-attribute-<key>` element attributes.
   */
  trackProps?: EventProperties;
}

type ButtonProps = React.ComponentProps<'button'> & ButtonSizing & ButtonExtraProps;

/**
 * For the few places that give a non-button element (a link, a label) the look of a button.
 * Takes the dashboard's size names, like `Button`.
 */
function buttonVariants({
  variant,
  size,
  className,
}: {
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  className?: string;
} = {}): string {
  const resolved = size ?? 'default';
  return xButtonVariants({
    variant,
    size: SIZE_MAP[resolved],
    className,
  });
}

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  children,
  onClick,
  type,
  trackId,
  trackAction,
  trackProps,
  ...props
}: ButtonProps): React.JSX.Element {
  const [pending, setPending] = React.useState(false);
  const isDisabled = disabled || loading || pending;

  // Callers pass `trackProps` as inline object literals, so a useMemo here would
  // miss every render anyway — just build the attributes directly.
  const captureAttributes = buildCaptureAttributes(trackId, trackProps);

  const resolvedSize = size ?? 'default';
  const isIconSize =
    resolvedSize === 'icon' || resolvedSize === 'iconSm' || resolvedSize === 'iconLg';
  const titleName = isIconSize && !props['aria-labelledby'] ? props.title : undefined;

  const handleClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>): void => {
      // Clicks are recorded by PostHog autocapture; the Button only owns the
      // action lifecycle here. A plain onClick always runs. When a trackAction
      // is also supplied, run it with a pending spinner that blocks
      // double-submits.
      onClick?.(event);

      if (trackAction) {
        setPending(true);
        void (async (): Promise<void> => {
          try {
            await trackAction(event);
          } catch {
            // Swallow: the action is responsible for user-facing error handling;
            // this only clears the spinner so the button never gets stuck.
          } finally {
            setPending(false);
          }
        })();
      }
    },
    [onClick, trackAction],
  );

  const classes = className;

  // `asChild`: the one child element becomes the button (the package's `render`).
  const asChildElement = asChild && React.isValidElement(children) ? children : null;

  return (
    <XButton
      variant={variant ?? undefined}
      size={SIZE_MAP[resolvedSize]}
      className={classes}
      disabled={isDisabled}
      onClick={handleClick as React.MouseEventHandler<HTMLElement>}
      // A native `<button>` with no `type` submits its form. Base UI would make it `type="button"`, so
      // keep the browser's default to leave existing forms working.
      type={asChildElement ? type : (type ?? 'submit')}
      nativeButton={asChildElement ? false : undefined}
      render={asChildElement ?? undefined}
      aria-label={titleName}
      {...captureAttributes}
      {...props}
    >
      {asChildElement ? undefined : (
        <>
          {(loading || pending) && <Loader2 className='size-4 animate-spin' />}
          {children}
        </>
      )}
    </XButton>
  );
}

export { Button, buttonVariants };
export type { ButtonProps };
