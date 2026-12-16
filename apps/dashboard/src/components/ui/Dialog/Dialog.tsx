import React, { ReactNode, RefObject, useState, useEffect } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import Drawer from '../Drawer';
import { cn } from '../../../utils/classNames';
import { useOverlayEffect } from '../../../machines/stateMachine';
import { useScope } from '../../../shortcuts';

export interface DialogProps {
  trigger?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  className?: string;
  /**
   * Tailwind z-index class for the overlay + content. Defaults to `z-50`. Raise
   * it (e.g. `z-10000`) when the dialog is opened from inside a higher-z
   * surface such as the Cmd+K dialog (`z-9999`).
   */
  zIndexClassName?: string;
  focusRef?: RefObject<HTMLElement | null>;
  /**
   * Escape hatch for the dialog's open auto-focus. When provided it takes
   * precedence over `focusRef` — e.g. pass `(e) => e.preventDefault()` to stop
   * the dialog stealing focus so a child can manage focus on its own schedule.
   */
  onOpenAutoFocus?: (e: Event) => void;
  onEscapeKeyDown?: React.ComponentPropsWithoutRef<
    typeof DialogPrimitive.Content
  >['onEscapeKeyDown'];
  onPointerDownOutside?: React.ComponentPropsWithoutRef<
    typeof DialogPrimitive.Content
  >['onPointerDownOutside'];
  onInteractOutside?: React.ComponentPropsWithoutRef<
    typeof DialogPrimitive.Content
  >['onInteractOutside'];
  testId?: string;
  /** Keep the Radix modal on small screens instead of switching to the default drawer. */
  mobileVariant?: 'drawer' | 'dialog';
}

/**
 * Dialog Component
 *
 * A flexible dialog component built on Radix UI Dialog primitives.
 *
 * @example
 * // Simple usage
 * <Dialog trigger={<button>Open</button>}>
 *   <p>Dialog content</p>
 * </Dialog>
 *
 * @example
 * // Controlled
 * <Dialog open={isOpen} onOpenChange={setIsOpen}>
 *   <p>Content</p>
 * </Dialog>
 */
export const Dialog = ({
  trigger,
  children,
  open,
  onOpenChange,
  title,
  description,
  className,
  zIndexClassName = 'z-50',
  focusRef,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  testId,
  mobileVariant = 'drawer',
}: DialogProps): React.ReactElement => {
  const [isMobile, setIsMobile] = useState(false);
  useOverlayEffect(open ?? false);
  // Claims the keyboard for as long as the dialog is up, so shortcuts belonging
  // to the page behind it stay out of the way.
  useScope('modal', open ?? false);

  // Detect screen size changes
  useEffect(() => {
    const checkMobile = (): void => {
      setIsMobile(window.innerWidth < 600);
    };

    // Initial check
    checkMobile();

    // Add listener for window resize
    window.addEventListener('resize', checkMobile);

    // Cleanup
    return (): void => window.removeEventListener('resize', checkMobile);
  }, []);

  // Use Drawer for mobile screens
  if (isMobile && mobileVariant === 'drawer') {
    return (
      <Drawer
        {...(trigger !== undefined && { trigger })}
        {...(open !== undefined && { open })}
        {...(onOpenChange !== undefined && { onOpenChange })}
      >
        {children}
      </Drawer>
    );
  }

  // Use Dialog for desktop screens
  return (
    <DialogPrimitive.Root
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange })}
      modal={true}
    >
      {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}

      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'fixed inset-0 bg-black/50 backdrop-blur-xs',
            zIndexClassName,
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
          )}
        />

        <DialogPrimitive.Content
          {...(onOpenAutoFocus
            ? { onOpenAutoFocus }
            : focusRef !== undefined && {
                onOpenAutoFocus: (event: Event) => {
                  event.preventDefault();
                  if (focusRef.current) {
                    focusRef.current.focus();
                  } else {
                    // focusRef may not be populated yet (e.g. child assigns it in a
                    // ref callback that hasn't fired). Retry after the next paint.
                    requestAnimationFrame(() => {
                      focusRef.current?.focus();
                    });
                  }
                },
              })}
          onInteractOutside={event => {
            const target = (event.detail?.originalEvent?.target ?? null) as Element | null;
            if (
              target?.closest?.(
                '[data-slot="toast"], [data-slot="toast-viewport"], [data-above-dialogs]',
              )
            ) {
              event.preventDefault();
              return;
            }
            onInteractOutside?.(event);
          }}
          // Temporary: a hovered tooltip is open on top of the dialog, so Escape closes only the
          // tooltip (as Radix's tooltip did). The Dialog wave replaces this with the Base UI dialog.
          onEscapeKeyDown={event => {
            if (document.querySelector('[data-slot="tooltip-content"][data-open]')) {
              event.preventDefault();
              return;
            }
            onEscapeKeyDown?.(event);
          }}
          {...(onPointerDownOutside && { onPointerDownOutside })}
          data-testid={testId ?? 'dialog-content'}
          className={cn(
            'fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
            'w-full',
            'max-w-md',
            'bg-popover text-popover-foreground rounded-lg shadow-lg',
            'outline-hidden focus:outline-hidden',
            zIndexClassName,
            'data-[state=open]:animate-in data-[state=closed]:animate-out',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
            'data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
            'duration-200',
            className,
          )}
        >
          {/* Hidden title and description for accessibility */}
          {title && <DialogPrimitive.Title className='hidden'>{title}</DialogPrimitive.Title>}
          {description && (
            <DialogPrimitive.Description className='hidden'>
              {description}
            </DialogPrimitive.Description>
          )}

          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

Dialog.displayName = 'Dialog';

export default Dialog;
