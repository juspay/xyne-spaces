import { cn } from '../../../utils/classNames';
import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { Popover as UiPopover, PopoverContent, PopoverTrigger } from '@xyne/ui/components/popover';
import { useOverlayFocusHandoff } from '../dropdown-menu';
import { useTabPastPopup } from './useTabPastPopup';
import { closeOnStoppedEscape, vetoDismissal, type OutsideEvent } from './popoverDismiss';

type ContentProps = React.ComponentProps<typeof PopoverContent>;

export interface PopoverProps {
  trigger: React.ReactNode;
  children: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
  side?: ContentProps['side'];
  align?: ContentProps['align'];
  sideOffset?: number;
  alignOffset?: number;
  avoidCollisions?: boolean;
  collisionBoundary?: ContentProps['collisionBoundary'];
  collisionPadding?: ContentProps['collisionPadding'];
  arrowPadding?: number;
  sticky?: 'partial' | 'always';
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: OutsideEvent) => void;
  onFocusOutside?: (event: OutsideEvent) => void;
  onInteractOutside?: (event: OutsideEvent) => void;
  container?: ContentProps['container'];
  /** Layout only (width, max height, `p-0` for content that draws its own padding). The look is the package's. */
  className?: string;
  /** Temporary, passed as is: the layer of the popover when its host sits above z-50 (e.g. `z-80`). Goes with Tooltip's in the removal wave. */
  positionerClassName?: string;
  focusRef?: React.RefObject<HTMLElement | null>;
  /** A ref to anything with `getBoundingClientRect`: the popover opens next to it, not the trigger. */
  anchor?: React.RefObject<{ getBoundingClientRect: () => DOMRect } | null>;
}

/**
 * `@radix-ui/react-popover` Content for a popover built straight on the primitive whose items can open
 * a dialog. The content mounts when the popover opens, so the dialogs already up at that moment are
 * recorded on mount; on close, focus is left with a dialog that appeared since (the site's own
 * `onCloseAutoFocus` runs first and can still prevent the default).
 */
export const HandoffPopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ onCloseAutoFocus, ...props }, ref) => {
  const handoff = useOverlayFocusHandoff();
  const { onOpenChange: noteOpened } = handoff;
  React.useEffect(() => {
    noteOpened(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <PopoverPrimitive.Content
      ref={ref}
      {...props}
      onCloseAutoFocus={event => {
        onCloseAutoFocus?.(event);
        handoff.onCloseAutoFocus(event);
      }}
    />
  );
});
HandoffPopoverContent.displayName = 'HandoffPopoverContent';

/**
 * Popover Component
 *
 * The dashboard's popover, drawn with `@xyne/ui`'s Popover (Base UI). The package carries the look
 * (content-sized card, 6px corners, border, 16px padding); this wrapper carries logic only: the
 * `trigger` prop, Radix-style dismiss and focus handlers, `focusRef`, `anchor` and the focus handoff
 * to a dialog that an item opens.
 *
 * @example
 * <Popover trigger={<button>Click me</button>} side='top' align='start' sideOffset={8}>
 *   Popover content
 * </Popover>
 *
 * @example
 * // Controlled, with a dismissal veto
 * <Popover
 *   trigger={<button>Click me</button>}
 *   open={isOpen}
 *   onOpenChange={setIsOpen}
 *   onInteractOutside={e => e.preventDefault()}
 * >
 *   Controlled popover
 * </Popover>
 */
export const Popover = ({
  trigger,
  children,
  open,
  defaultOpen,
  onOpenChange,
  modal = false,
  side,
  align = 'center',
  sideOffset = 4,
  alignOffset,
  avoidCollisions = true,
  collisionBoundary,
  collisionPadding = 0,
  arrowPadding = 0,
  sticky = 'partial',
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onPointerDownOutside,
  onFocusOutside,
  onInteractOutside,
  container,
  className,
  positionerClassName,
  focusRef,
  anchor,
}: PopoverProps): React.ReactElement => {
  const portalContainer =
    container ??
    (typeof document === 'undefined'
      ? undefined
      : (document.querySelector<HTMLElement>('[data-popover-portal-container]') ?? undefined));

  // Dialogs that were up when the popover opened: an item that opens a new one keeps focus there.
  const handoff = useOverlayFocusHandoff();
  // A popover opened by its parent (controlled `open`) never calls onOpenChange(true).
  const { onOpenChange: noteOpened } = handoff;
  React.useEffect(() => {
    if (open) noteOpened(true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const actionsRef = React.useRef<BasePopover.Root.Actions | null>(null);
  const pressedOutside = React.useRef(false);

  // Radix let a call site veto a dismissal by calling `preventDefault` on the event it was handed.
  // Base UI reports the reason of a close and lets it be cancelled, so rebuild those events here.
  const handleOpenChange = (next: boolean, details: BasePopover.Root.ChangeEventDetails) => {
    if (
      !next &&
      vetoDismissal(details, {
        onEscapeKeyDown,
        onPointerDownOutside,
        onFocusOutside,
        onInteractOutside,
      })
    )
      return;
    // Radix never returned focus to the trigger after an interaction outside: the press moves it.
    pressedOutside.current =
      !next && (details.reason === 'outside-press' || details.reason === 'focus-out');
    handoff.onOpenChange(next);
    onOpenChange?.(next);
  };

  // A popup that never takes focus keeps Tab moving on to the next field, as Radix's did (see PopoverParts).
  const [focusStayed, setFocusStayed] = React.useState(false);
  useTabPastPopup(focusStayed);
  const initialFocus =
    onOpenAutoFocus || focusRef
      ? () => {
          const event = new Event('popover.openAutoFocus', { cancelable: true });
          onOpenAutoFocus?.(event);
          setFocusStayed(event.defaultPrevented);
          if (event.defaultPrevented) return false;
          return focusRef?.current ?? true;
        }
      : undefined;
  const finalFocus = () => {
    const event = new Event('popover.closeAutoFocus', { cancelable: true });
    onCloseAutoFocus?.(event);
    handoff.onCloseAutoFocus(event);
    if (pressedOutside.current) return false;
    return !event.defaultPrevented;
  };

  // Base UI's trigger is the element it renders; a native `<button>` needs no extra role.
  const triggerNode = React.isValidElement(trigger) ? (
    <PopoverTrigger
      // Base UI keys the open trigger by this id; an id only on the rendered element leaves it unmatched.
      {...((trigger.props as { id?: string }).id !== undefined && {
        id: (trigger.props as { id?: string }).id,
      })}
      render={trigger as React.ReactElement<Record<string, unknown>>}
      nativeButton={typeof trigger.type !== 'string' || trigger.type === 'button'}
    />
  ) : (
    <PopoverTrigger>{trigger}</PopoverTrigger>
  );

  return (
    <UiPopover
      actionsRef={actionsRef}
      {...(open !== undefined && { open })}
      {...(defaultOpen !== undefined && { defaultOpen })}
      onOpenChange={handleOpenChange}
      modal={modal}
    >
      {triggerNode}
      <PopoverContent
        {...(side !== undefined && { side })}
        align={align}
        sideOffset={sideOffset}
        {...(alignOffset !== undefined && { alignOffset })}
        {...(initialFocus !== undefined && { initialFocus })}
        {...(focusStayed && { renderGuards: false })}
        finalFocus={finalFocus}
        collisionPadding={collisionPadding}
        arrowPadding={arrowPadding}
        sticky={sticky === 'always'}
        {...(collisionBoundary !== undefined && { collisionBoundary })}
        {...(anchor !== undefined && { anchor: () => anchor.current })}
        {...(!avoidCollisions && { collisionAvoidance: { side: 'none', align: 'none' } })}
        {...(portalContainer !== undefined && { container: portalContainer })}
        className={cn('pointer-events-auto', className)}
        onKeyDownCapture={event =>
          closeOnStoppedEscape(event, () => actionsRef.current?.close(), onEscapeKeyDown)
        }
        {...(positionerClassName !== undefined && { positionerClassName })}
      >
        {children}
      </PopoverContent>
    </UiPopover>
  );
};

Popover.displayName = 'Popover';
