import * as React from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { Popover as UiPopover, PopoverContent, PopoverTrigger } from '@xyne/ui/components/popover';
import { cn } from '../../../utils/classNames';

type ContentProps = React.ComponentProps<typeof PopoverContent>;
type PositionerProps = NonNullable<ContentProps['positionerProps']>;
type PortalProps = NonNullable<ContentProps['portalProps']>;

/** Radix' outside-press events carry the original DOM event in `detail`. */
type OutsideEvent = CustomEvent<{ originalEvent: Event | undefined }>;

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
  collisionBoundary?: PositionerProps['collisionBoundary'];
  collisionPadding?: PositionerProps['collisionPadding'];
  arrowPadding?: number;
  sticky?: 'partial' | 'always';
  /** Ignored: Base UI has no equivalent and no call site sets it. */
  hideWhenDetached?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: OutsideEvent) => void;
  onFocusOutside?: (event: OutsideEvent) => void;
  onInteractOutside?: (event: OutsideEvent) => void;
  /** Ignored: Base UI unmounts a closed popup, and no call site keeps one mounted. */
  forceMount?: boolean;
  container?: PortalProps['container'];
  className?: string;
  showArrow?: boolean;
  arrowWidth?: number;
  arrowHeight?: number;
  showClose?: boolean;
  closeButtonClassName?: string;
  focusRef?: React.RefObject<HTMLElement | null>;
  /** A ref to anything with `getBoundingClientRect`: the popover opens next to it, not the trigger. */
  anchor?: React.RefObject<{ getBoundingClientRect: () => DOMRect } | null>;
}

/**
 * Popover Component
 *
 * A flexible popover component drawn with `@xyne/ui`'s Popover (Base UI). The Radix
 * call-site props are kept (see the mapping in the code); `forceMount` and `hideWhenDetached`
 * have no Base UI equivalent and are ignored (no call site uses them).
 *
 * @example
 * // Simple usage with string content
 * <Popover trigger={<button>Click me</button>}>
 *   This is a popover
 * </Popover>
 *
 * @example
 * // With React element content
 * <Popover trigger={<button>Click me</button>}>
 *   <div>
 *     <strong>Rich content</strong>
 *     <p>With multiple elements</p>
 *   </div>
 * </Popover>
 *
 * @example
 * // Set position (side, align, offsets)
 * <Popover
 *   trigger={<button>Click me</button>}
 *   side="top" // 'top' | 'right' | 'bottom' | 'left'
 *   align="center" // 'start' | 'center' | 'end'
 *   sideOffset={8} // Distance from trigger (in pixels)
 *   alignOffset={4} // Additional offset for alignment
 * >
 *   Positioned popover
 * </Popover>
 *
 * @example
 * // Set collision boundary and padding
 * <Popover
 *   trigger={<button>Click me</button>}
 *   side="bottom"
 *   avoidCollisions={true} // Auto-adjust position to avoid collisions
 *   collisionBoundary={[document.body]} // Element(s) to check collisions against
 *   collisionPadding={8} // Padding around collision boundary
 * >
 *   Collision-aware popover
 * </Popover>
 *
 * @example
 * // Controlled popover (programmatic control)
 * <Popover
 *   trigger={<button>Click me</button>}
 *   open={isOpen}
 *   onOpenChange={setIsOpen}
 *   defaultOpen={false}
 * >
 *   Controlled popover
 * </Popover>
 *
 * @example
 * // Modal popover (traps focus)
 * <Popover
 *   trigger={<button>Click me</button>}
 *   modal={true}
 * >
 *   Modal popover
 * </Popover>
 *
 * @example
 * // With arrow
 * <Popover
 *   trigger={<button>Click me</button>}
 *   showArrow={true}
 *   arrowWidth={10}
 *   arrowHeight={5}
 * >
 *   Popover with arrow
 * </Popover>
 *
 * @example
 * // With close button
 * <Popover
 *   trigger={<button>Click me</button>}
 *   showClose={true}
 * >
 *   Popover with close button
 * </Popover>
 *
 * @example
 * // Custom focus handlers
 * <Popover
 *   trigger={<button>Click me</button>}
 *   onOpenAutoFocus={(e) => e.preventDefault()}
 *   onCloseAutoFocus={(e) => e.preventDefault()}
 *   onEscapeKeyDown={(e) => console.log('Escape pressed')}
 * >
 *   Custom focus handlers
 * </Popover>
 *
 * @example
 * // Complete example with all positioning options
 * <Popover
 *   trigger={<button>Click me</button>}
 *   side="top"
 *   align="start"
 *   sideOffset={10}
 *   alignOffset={5}
 *   avoidCollisions={true}
 *   collisionBoundary={[document.body]}
 *   collisionPadding={8}
 *   arrowPadding={0}
 *   sticky="partial" // 'always' | 'partial'
 *   hideWhenDetached={false}
 *   showArrow={true}
 *   arrowWidth={10}
 *   arrowHeight={5}
 *   modal={false}
 * >
 *   Fully configured popover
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
  showArrow = false,
  arrowWidth = 10,
  arrowHeight = 5,
  showClose = false,
  closeButtonClassName,
  focusRef,
  anchor,
}: PopoverProps): React.ReactElement => {
  const portalContainer =
    container ??
    (typeof document === 'undefined'
      ? undefined
      : (document.querySelector<HTMLElement>('[data-popover-portal-container]') ?? undefined));

  // Radix let a call site veto a dismissal by calling `preventDefault` on the event it was handed.
  // Base UI reports the reason of a close and lets it be cancelled, so rebuild those events here.
  const handleOpenChange = (next: boolean, details: PopoverPrimitive.Root.ChangeEventDetails) => {
    if (!next) {
      const original = details.event;
      const outside = (name: string): OutsideEvent => {
        const event = new CustomEvent(name, {
          cancelable: true,
          detail: { originalEvent: original },
        }) as OutsideEvent;
        original?.target?.dispatchEvent(event);
        return event;
      };
      let prevented = false;
      if (details.reason === 'escape-key' && onEscapeKeyDown) {
        const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        onEscapeKeyDown(event);
        prevented = event.defaultPrevented;
      } else if (details.reason === 'outside-press' || details.reason === 'focus-out') {
        const handler = details.reason === 'outside-press' ? onPointerDownOutside : onFocusOutside;
        if (handler) {
          const event = outside('popover.outside');
          handler(event);
          prevented = event.defaultPrevented;
        }
        if (!prevented && onInteractOutside) {
          const event = outside('popover.interactOutside');
          onInteractOutside(event);
          prevented = event.defaultPrevented;
        }
      }
      if (prevented) {
        details.cancel();
        return;
      }
    }
    onOpenChange?.(next);
  };

  const initialFocus =
    onOpenAutoFocus || focusRef
      ? () => {
          const event = new Event('popover.openAutoFocus', { cancelable: true });
          onOpenAutoFocus?.(event);
          if (event.defaultPrevented) return false;
          return focusRef?.current ?? true;
        }
      : undefined;
  const finalFocus = onCloseAutoFocus
    ? () => {
        const event = new Event('popover.closeAutoFocus', { cancelable: true });
        onCloseAutoFocus(event);
        return !event.defaultPrevented;
      }
    : undefined;

  // Base UI's trigger is the element it renders; a native `<button>` needs no extra role.
  const triggerNode = React.isValidElement(trigger) ? (
    <PopoverTrigger
      render={trigger as React.ReactElement<Record<string, unknown>>}
      nativeButton={typeof trigger.type !== 'string' || trigger.type === 'button'}
    />
  ) : (
    <PopoverTrigger>{trigger}</PopoverTrigger>
  );

  const positionerProps: PositionerProps = {
    className: 'z-60',
    collisionPadding,
    arrowPadding,
    sticky: sticky === 'always',
    ...(collisionBoundary !== undefined && { collisionBoundary }),
    ...(anchor !== undefined && { anchor: () => anchor.current }),
    ...(!avoidCollisions && { collisionAvoidance: { side: 'none', align: 'none' } }),
  };

  return (
    <UiPopover
      {...(open !== undefined && { open })}
      {...(defaultOpen !== undefined && { defaultOpen })}
      onOpenChange={handleOpenChange}
      modal={modal}
    >
      {triggerNode}
      <PopoverContent
        {...(side !== undefined && { side })}
        align={align}
        // Radix counted the arrow's height as part of the gap; Base UI does not.
        sideOffset={sideOffset + (showArrow ? arrowHeight : 0)}
        {...(alignOffset !== undefined && { alignOffset })}
        {...(initialFocus !== undefined && { initialFocus })}
        {...(finalFocus !== undefined && { finalFocus })}
        positionerProps={positionerProps}
        portalProps={portalContainer !== undefined ? { container: portalContainer } : {}}
        className={cn(
          // The package look is shadcn's (288px, 8px corners, 10px padding, ring). The dashboard
          // keeps its own: content-sized, 6px corners, a border, 16px padding, inherited text.
          'block w-fit gap-0 rounded-md border p-4 text-[1em] ring-0',
          className,
        )}
      >
        {children}
        {showArrow && (
          <PopoverPrimitive.Arrow className='flex data-[side=bottom]:-top-[5px] data-[side=left]:-right-[7.5px] data-[side=left]:rotate-90 data-[side=right]:-left-[7.5px] data-[side=right]:-rotate-90 data-[side=top]:-bottom-[5px] data-[side=top]:rotate-180'>
            <svg
              width={arrowWidth}
              height={arrowHeight}
              viewBox='0 0 10 5'
              className='fill-popover'
            >
              <path d='M0 5 L5 0 L10 5 Z' />
            </svg>
          </PopoverPrimitive.Arrow>
        )}
        {showClose && (
          <PopoverPrimitive.Close
            className={cn(
              'absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none',
              closeButtonClassName,
            )}
            aria-label='Close'
          >
            <svg
              xmlns='http://www.w3.org/2000/svg'
              width='15'
              height='15'
              viewBox='0 0 15 15'
              fill='none'
            >
              <path
                d='M11.7816 4.03157C12.0062 3.80702 12.0062 3.44295 11.7816 3.2184C11.5571 2.99385 11.193 2.99385 10.9685 3.2184L7.50005 6.68682L4.03164 3.2184C3.80708 2.99385 3.44301 2.99385 3.21846 3.2184C2.99391 3.44295 2.99391 3.80702 3.21846 4.03157L6.68688 7.49999L3.21846 10.9684C2.99391 11.193 2.99391 11.557 3.21846 11.7816C3.44301 12.0061 3.80708 12.0061 4.03164 11.7816L7.50005 8.31316L10.9685 11.7816C11.193 12.0061 11.5571 12.0061 11.7816 11.7816C12.0062 11.557 12.0062 11.193 11.7816 10.9684L8.31322 7.49999L11.7816 4.03157Z'
                fill='currentColor'
                fillRule='evenodd'
                clipRule='evenodd'
              />
            </svg>
          </PopoverPrimitive.Close>
        )}
      </PopoverContent>
    </UiPopover>
  );
};

Popover.displayName = 'Popover';
