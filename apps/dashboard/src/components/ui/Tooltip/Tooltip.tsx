import * as React from 'react';
import {
  Tooltip as UiTooltip,
  TooltipContent,
  TooltipProvider as UiTooltipProvider,
  TooltipTrigger,
} from '@xyne/ui/components/tooltip';
import { useOverlayZIndex } from '../../../contexts/OverlayZIndexContext';
import { cn } from '../../../utils/classNames';

/**
 * The stock tooltip sits 4px from its trigger; the Radix one this wrapper replaced
 * sat about 10px away (Radix adds the arrow's height to `sideOffset`). Every call
 * site's `sideOffset` is on top of that, so the swap changes nothing on screen.
 * Set it to 0 to take the package's spacing.
 */
const TOOLTIP_GAP = 10;

/** Above the dashboard's `z-50` dialogs and drawers, like the Radix tooltip it replaced. */
const DEFAULT_Z_INDEX_CLASS = 'z-60';

type ContentProps = React.ComponentProps<typeof TooltipContent>;

interface TriggerChildProps {
  'aria-label'?: string | undefined;
  id?: string | undefined;
}

export interface TooltipProps {
  children: React.ReactNode;
  content: string | React.ReactNode;
  /** Milliseconds before the tooltip opens on hover. */
  delayDuration?: number;
  /** Ignored: the skip-delay belongs to the root `TooltipProvider`. Kept so call sites compile. */
  skipDelayDuration?: number;
  /** Ignored: provider options belong to the root `TooltipProvider`. Kept so call sites compile. */
  providerProps?: unknown;
  side?: ContentProps['side'];
  align?: ContentProps['align'];
  sideOffset?: number;
  alignOffset?: number;
  /** `false` lets the tooltip sit over its trigger instead of flipping or sliding. */
  avoidCollisions?: boolean;
  collisionPadding?: ContentProps['collisionPadding'];
  showArrow?: boolean;
  /** Classes for the tooltip bubble, merged after the wrapper's `flex max-w-none text-balance`. */
  className?: string;
  /** Classes for the arrow, for a bubble drawn in other colours. */
  arrowClassName?: string;
  /**
   * Tailwind z-index class for the tooltip. Defaults to the enclosing
   * `OverlayZIndexContext` (Cmd+K raises it), then `z-60`.
   */
  zIndexClassName?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Single shared Tooltip provider — mount ONCE at app root. Per-instance providers
 * meant 500 channel rows = 500 providers (timers/listeners), churned on every
 * dir↔dm mount/unmount. Each tooltip still takes its own `delayDuration`; the
 * provider's job is the skip-delay: after one tooltip opens, the next one opens
 * at once while the pointer moves along a row of controls.
 */
export const TooltipProvider = ({
  delayDuration = 0,
  children,
}: {
  delayDuration?: number;
  children?: React.ReactNode;
}): React.ReactElement => <UiTooltipProvider delay={delayDuration}>{children}</UiTooltipProvider>;

/**
 * Tooltip Component
 *
 * The dashboard's tooltip, drawn with `@xyne/ui`'s Tooltip (Base UI). The
 * `content` prop API is unchanged so call sites keep their shape.
 *
 * - The trigger is the child itself (it must forward its props and ref to a
 *   DOM element, as with any Radix `asChild`).
 * - A string `content` is also set as the trigger's `aria-description`, unless
 *   it repeats the child's `aria-label`.
 * - Empty `content` renders the child bare.
 *
 * @example
 * <Tooltip content="Reply in thread">
 *   <button aria-label="Reply in thread">…</button>
 * </Tooltip>
 *
 * @example
 * // Delay, placement, and a controlled tooltip
 * <Tooltip content="Schedule" delayDuration={500} side="bottom" sideOffset={6} open={false}>
 *   <button>…</button>
 * </Tooltip>
 */
export const Tooltip = ({
  children,
  content,
  delayDuration = 0,
  skipDelayDuration: _skipDelayDuration,
  providerProps: _providerProps,
  side,
  align = 'center',
  sideOffset = 0,
  alignOffset,
  avoidCollisions = true,
  collisionPadding,
  showArrow = true,
  className,
  arrowClassName,
  zIndexClassName,
  open,
  defaultOpen,
  onOpenChange,
}: TooltipProps): React.ReactElement => {
  const overlayZIndex = useOverlayZIndex();

  if (content === null || content === undefined || content === false || content === '') {
    return <>{children}</>;
  }

  const child: React.ReactElement<TriggerChildProps> = React.isValidElement<TriggerChildProps>(
    children,
  ) ? (
    children
  ) : (
    <span>{children}</span>
  );

  // A trigger already labelled with the same text would be announced twice.
  const ownLabel = child.props['aria-label'];
  const description =
    typeof content === 'string' && content.trim().toLowerCase() !== ownLabel?.trim().toLowerCase()
      ? content
      : undefined;

  // Base UI closes a tooltip a few ms after it opens when the `id` sits on the
  // rendered element, so the id goes on the Trigger instead (same DOM result).
  const { id } = child.props;

  return (
    <UiTooltip open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <TooltipTrigger
        {...(id !== undefined && { id })}
        delay={delayDuration}
        aria-description={description}
        render={id !== undefined ? React.cloneElement(child, { id: undefined }) : child}
      />
      <TooltipContent
        {...(side !== undefined && { side })}
        align={align}
        sideOffset={sideOffset + TOOLTIP_GAP}
        {...(alignOffset !== undefined && { alignOffset })}
        {...(collisionPadding !== undefined && { collisionPadding })}
        {...(!avoidCollisions && {
          collisionAvoidance: { side: 'none', align: 'none', fallbackAxisSide: 'none' },
        })}
        positionerClassName={zIndexClassName ?? overlayZIndex ?? DEFAULT_Z_INDEX_CLASS}
        showArrow={showArrow}
        {...(arrowClassName !== undefined && { arrowClassName })}
        className={cn('flex max-w-none text-balance', className)}
      >
        {content}
      </TooltipContent>
    </UiTooltip>
  );
};

Tooltip.displayName = 'Tooltip';

export default Tooltip;
