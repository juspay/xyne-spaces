import React, { ReactElement, ReactNode, RefObject, useCallback, useEffect, useState } from 'react';
import type * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Dialog as XDialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@xyne/ui/components/dialog';
import Drawer from '../Drawer';
import { cn } from '../../../utils/classNames';
import { OverlayZIndexContext } from '../../../contexts/OverlayZIndexContext';
import { useOverlayEffect } from '../../../machines/stateMachine';
import { useScope } from '../../../shortcuts';

/**
 * Popups the dashboard still draws with Radix portal to `<body>`, outside the dialog's own tree, so
 * Base UI reads a click inside them as an outside press. Clicks on these never dismiss a dialog.
 * (Base UI popups inside a dialog are part of its floating tree and need no entry here.)
 */
const KEEP_OPEN_SELECTOR = [
  '[data-radix-popper-content-wrapper]',
  '[data-radix-select-content]',
  '[data-radix-menu-content]',
  '[data-slot="toast"]',
  '[data-slot="toast-viewport"]',
  '[data-above-dialogs]',
].join(', ');

/**
 * A popup of any kind that is open on top of the dialog. A click on the dialog's backdrop while one is
 * open closes only that popup (it dismisses itself); the dialog stays until the next click (N1, as with
 * Radix). Radix popups and the package's Base UI Popover, Select and Combobox are listed.
 */
const OPEN_POPUP_SELECTOR = [
  '[data-radix-popper-content-wrapper]',
  '[data-radix-select-content]',
  '[data-radix-menu-content]',
  '[data-slot="popover-content"][data-open]',
  '[data-slot="select-content"][data-open]',
  '[data-slot="combobox-content"][data-open]',
].join(', ');

type ContentProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>;

/**
 * Hands a Base UI dismiss to a Radix-style handler: the handler gets a cancelable event (dispatched
 * on the real target, `detail.originalEvent` set) and `preventDefault()` keeps the dialog open.
 */
const dismissPrevented = (
  name: string,
  original: Event | undefined,
  handler: ((event: never) => void) | undefined,
): boolean => {
  if (!handler || !original) return false;
  const event = new CustomEvent(name, { cancelable: true, detail: { originalEvent: original } });
  const target = original.target;
  if (target instanceof Element) target.dispatchEvent(event);
  handler(event as never);
  return event.defaultPrevented;
};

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
  onEscapeKeyDown?: ContentProps['onEscapeKeyDown'];
  onPointerDownOutside?: ContentProps['onPointerDownOutside'];
  onInteractOutside?: ContentProps['onInteractOutside'];
  testId?: string;
  /** Keep the Radix modal on small screens instead of switching to the default drawer. */
  mobileVariant?: 'drawer' | 'dialog';
}

/**
 * Dialog Component
 *
 * The dashboard's dialog, built on the @xyne/ui Dialog (Base UI). It keeps the look and props every
 * call site already uses; the Radix-style `onEscapeKeyDown`, `onPointerDownOutside`,
 * `onInteractOutside` and `onOpenAutoFocus` handlers are still honoured.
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

  const handleOpenChange = useCallback(
    (
      next: boolean,
      details: { reason: string; event: Event; cancel: () => void; allowPropagation: () => void },
    ): void => {
      if (!next) {
        if (details.reason === 'escape-key') {
          // A tooltip is open on top of the dialog: Escape closes only the tooltip, as Radix's
          // tooltip did. Base UI's dialog and tooltip each close on the same Escape (measured), so
          // the dialog steps aside and lets the keypress reach the tooltip.
          // The same holds for a Radix popover, select or menu open on top of the dialog.
          if (
            document.querySelector('[data-slot="tooltip-content"][data-open]') ||
            document.querySelector(OPEN_POPUP_SELECTOR)
          ) {
            details.cancel();
            details.allowPropagation();
            return;
          }
          if (dismissPrevented('escape', details.event, onEscapeKeyDown as never)) {
            details.cancel();
            return;
          }
        } else if (details.reason === 'outside-press') {
          const target = details.event.target as Element | null;
          if (
            target?.closest?.(KEEP_OPEN_SELECTOR) ||
            document.querySelector(OPEN_POPUP_SELECTOR) ||
            dismissPrevented(
              'dismissableLayer.pointerDownOutside',
              details.event,
              onPointerDownOutside as never,
            ) ||
            dismissPrevented(
              'dismissableLayer.interactOutside',
              details.event,
              onInteractOutside as never,
            )
          ) {
            details.cancel();
            return;
          }
        }
      }
      onOpenChange?.(next);
    },
    [onEscapeKeyDown, onPointerDownOutside, onInteractOutside, onOpenChange],
  );

  // Radix's `onOpenAutoFocus` / `focusRef` become Base UI's `initialFocus`.
  const initialFocus: (() => boolean | HTMLElement | void) | undefined =
    onOpenAutoFocus || focusRef !== undefined
      ? (): boolean | HTMLElement | void => {
          if (onOpenAutoFocus) {
            const event = new Event('focusScope.autoFocusOnMount', { cancelable: true });
            onOpenAutoFocus(event);
            return !event.defaultPrevented;
          }
          if (focusRef?.current) return focusRef.current;
          // focusRef may not be populated yet (a child assigns it in a ref callback that hasn't
          // fired): retry after the next paint and keep the default focus out of the way.
          requestAnimationFrame(() => focusRef?.current?.focus());
          return false;
        }
      : undefined;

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
    <XDialog {...(open !== undefined && { open })} modal onOpenChange={handleOpenChange}>
      {trigger && <DialogTrigger render={trigger as ReactElement} />}

      <DialogContent
        showCloseButton={false}
        {...(initialFocus !== undefined && { initialFocus })}
        data-testid={testId ?? 'dialog-content'}
        className={cn(
          // Compatibility, not look (see the REVIEW): the 250 call sites draw their own padding, gaps
          // and text size inside the dialog, so the popup's p-5, grid gap-4 and text-sm stay out of
          // their way until each site owns its layout. Text is 16px with the page's unitless 1.5
          // line-height: `text-base` would set an absolute 24px that unstyled labels inherit.
          'block p-0 text-[1rem] leading-normal',
          // The package popup's layer is z-50; a raised site lifts the popup only.
          zIndexClassName === 'z-50' ? undefined : zIndexClassName,
          // A site's own `max-w-*` has to win at every width, and the package popup also sets
          // `sm:max-w-md`, which would otherwise beat it from 640px up.
          className,
          className
            ?.split(/\s+/)
            .filter(token => token.startsWith('max-w-'))
            .map(token => `sm:${token}`)
            .join(' '),
        )}
      >
        {/* Hidden title and description for accessibility */}
        {title && <DialogTitle className='sr-only'>{title}</DialogTitle>}
        {description && <DialogDescription className='sr-only'>{description}</DialogDescription>}

        {/* Tooltips inside a raised dialog (z-60, z-70, z-110…) take its layer so they show above it */}
        <OverlayZIndexContext.Provider
          value={zIndexClassName === 'z-50' ? undefined : zIndexClassName}
        >
          {children}
        </OverlayZIndexContext.Provider>
      </DialogContent>
    </XDialog>
  );
};

Dialog.displayName = 'Dialog';

export default Dialog;
