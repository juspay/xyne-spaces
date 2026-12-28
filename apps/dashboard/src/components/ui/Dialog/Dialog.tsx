import React, {
  CSSProperties,
  ReactElement,
  ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useState,
} from 'react';
import {
  Dialog as XDialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@xyne/ui/components/dialog';
import Drawer from '../Drawer';
import type { OverlayDataProps } from '../Drawer/Drawer';
import { cn } from '../../../utils/classNames';
import { OverlayZIndexContext } from '../../../contexts/OverlayZIndexContext';
import { useOverlayEffect } from '../../../machines/stateMachine';
import { useScope } from '../../../shortcuts';
import { popupWasOpen, tooltipWasOpen } from '../overlayGuard';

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

/** Open modal popups, innermost last: only the topmost one pulls focus back. */
const openModalPopups: HTMLElement[] = [];

/** Layers that legitimately hold focus outside a modal popup (their own portals, nested layers, toasts). */
const FOCUS_OUTSIDE_OK_SELECTOR = [
  KEEP_OPEN_SELECTOR,
  '[data-overlay-portal]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="tooltip"]',
].join(', ');

/**
 * Radix's focus scope took focus back to the dialog when the focused element left the DOM (an editor
 * that collapses its toolbar on blur, a button that unmounts on click), so Tab kept cycling inside.
 * Base UI does not: focus drops to `<body>` and the next Tab escapes the dialog. This watches the popup
 * for such a removal and puts focus on the popup itself.
 */
const KeepFocusInside = (): React.ReactElement => {
  const marker = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    const popup = marker.current?.closest<HTMLElement>('[role="dialog"]');
    if (!popup) return;
    // A press outside an open popover closes it (DOM removal) before the browser moves focus to the
    // pressed field, so the check waits until the press is over and focus has settled.
    let pressed = false;
    let pending = false;
    const restore = (): void => {
      const active = document.activeElement;
      if ((active === null || active === document.body) && popup.isConnected) {
        popup.focus({ preventScroll: true });
      }
    };
    const settle = (): void => {
      pending = false;
      if (pressed) {
        pending = true;
        return;
      }
      restore();
    };
    const onDown = (): void => {
      pressed = true;
    };
    const onUp = (): void => {
      pressed = false;
      if (pending) setTimeout(settle, 0);
    };
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(settle, 0);
    });
    // Radix's FocusScope pulled focus back whenever it left a modal dialog, so a page autofocus that
    // fires after the dialog opens (a search box mounting late) could not steal it. Base UI's focus
    // manager does not, so this restores that. Layers that legitimately live outside the popup keep
    // focus, and a closing popup (focus returning to its trigger) is left alone.
    let lastInside: HTMLElement | null = null;
    openModalPopups.push(popup);
    const onFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (popup.contains(target)) {
        lastInside = target;
        return;
      }
      if (openModalPopups[openModalPopups.length - 1] !== popup) return;
      if (popup.hasAttribute('data-closed') || !popup.isConnected) return;
      if (target.closest(FOCUS_OUTSIDE_OK_SELECTOR)) return;
      const back = lastInside?.isConnected ? lastInside : popup;
      back.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    observer.observe(popup, { childList: true, subtree: true });
    return (): void => {
      observer.disconnect();
      document.removeEventListener('focusin', onFocusIn);
      const at = openModalPopups.indexOf(popup);
      if (at !== -1) openModalPopups.splice(at, 1);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
    };
  }, []);
  return <span ref={marker} hidden />;
};

/** The event a Radix-style outside-press handler receives (its shape, kept so call sites stay as they are). */
type PointerDownOutsideEvent = CustomEvent<{ originalEvent: PointerEvent }>;
type FocusOutsideEvent = CustomEvent<{ originalEvent: FocusEvent }>;

/** Width steps, in px: sm 384, md 448 (default), lg 512, xl 576, 2xl 672, 3xl 768, 4xl 896, 5xl 1024, full. */
export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | 'full';

const SIZE_CLASS: Record<DialogSize, string> = {
  sm: 'sm:max-w-sm',
  md: '',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-xl',
  '2xl': 'sm:max-w-2xl',
  '3xl': 'sm:max-w-3xl',
  '4xl': 'sm:max-w-4xl',
  '5xl': 'sm:max-w-5xl',
  // As big as the screen: no height cap either.
  full: 'max-w-[calc(100%-2rem)] sm:max-w-[calc(100%-2rem)] max-h-none',
};

/** Which dismissals close the dialog. `false` blocks both, an object picks one. */
export type DialogDismissible = boolean | { escape?: boolean; outsidePress?: boolean };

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

/** Extra attributes for the dialog's popup: `data-*` markers and the pointer handlers a viewer listens to. */
export type DialogContentExtraProps = Pick<
  React.HTMLAttributes<HTMLDivElement>,
  'onMouseEnter' | 'onMouseLeave' | 'onTouchStart' | 'aria-modal'
> &
  Partial<Record<`data-${string}`, string>>;

export interface DialogProps {
  trigger?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  className?: string;
  /** Width step; omit for the default 448px (`md`). A site's own `max-w-*` class still wins. */
  size?: DialogSize;
  /**
   * What may close the dialog: `false` blocks Escape and outside presses, `{ escape, outsidePress }`
   * picks one. Default true. Replaces hand-written `onEscapeKeyDown` / `onInteractOutside` that only
   * call `preventDefault()`.
   */
  dismissible?: DialogDismissible;
  /**
   * `false` draws a window that does not block the page: no backdrop (unless `backdropClassName` asks
   * for one), no focus trap, no page-scroll lock, and the keyboard scope stays with the page.
   * Default true.
   */
  modal?: boolean;
  /**
   * The one switch for the dimmed backdrop. An explicit value always wins, so it cannot disagree
   * with `modal`: `false` leaves the page undimmed even on a modal dialog (focus trap kept, the
   * Cmd+K palette); `true` dims even a non-modal window. Unset: a modal dialog dims, a non-modal one
   * does not, unless `backdropClassName` is given (the light dim of the citation preview).
   */
  backdrop?: boolean;
  /** Render into this element instead of `<body>` (the desktop app's floating incoming-call window). */
  container?: HTMLElement;
  /** `top` pins the popup near the top edge (command palettes); `center` is the default. */
  placement?: 'center' | 'top';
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
  /**
   * Runs when the dialog has closed and focus is about to go back to where it was.
   * `preventDefault()` leaves focus where it is (e.g. a pick that navigated).
   */
  onCloseAutoFocus?: (e: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: PointerDownOutsideEvent) => void;
  onInteractOutside?: (event: PointerDownOutsideEvent | FocusOutsideEvent) => void;
  testId?: string;
  /** Keep the centred dialog on small screens instead of switching to the bottom drawer. */
  mobileVariant?: 'drawer' | 'dialog';
  /**
   * `data-*` attributes (e.g. `data-track-name`) for the area a press outside the dialog lands on,
   * so a click on the backdrop can be tracked as it was before the move to Base UI.
   */
  overlayProps?: OverlayDataProps;
  /**
   * Classes merged onto the backdrop, after the package look. For a site whose backdrop has to sit on
   * the same layer as its raised popup (`zIndexClassName` lifts the popup only), e.g. `z-56`.
   */
  backdropClassName?: string;
  /** Inline style on the popup, e.g. a background image a viewer draws behind its content. */
  style?: CSSProperties;
  /** Extra attributes on the popup: `data-*` markers and `onMouseEnter` / `onMouseLeave` / `onTouchStart`. */
  contentProps?: DialogContentExtraProps;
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
  size,
  dismissible = true,
  modal = true,
  placement = 'center',
  backdrop,
  container,
  zIndexClassName = 'z-50',
  focusRef,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  testId,
  mobileVariant = 'drawer',
  overlayProps,
  backdropClassName,
  style,
  contentProps,
}: DialogProps): React.ReactElement => {
  const [isMobile, setIsMobile] = useState(false);
  useOverlayEffect(modal && (open ?? false));
  // Claims the keyboard for as long as the dialog is up, so shortcuts belonging
  // to the page behind it stay out of the way.
  useScope('modal', modal && (open ?? false));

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
      details?: { reason: string; event: Event; cancel: () => void; allowPropagation: () => void },
    ): void => {
      if (!next && details) {
        const canEscape =
          typeof dismissible === 'object' ? dismissible.escape !== false : dismissible;
        const canPress =
          typeof dismissible === 'object' ? dismissible.outsidePress !== false : dismissible;
        if (
          (details.reason === 'escape-key' && !canEscape) ||
          (details.reason === 'outside-press' && !canPress)
        ) {
          details.cancel();
          return;
        }
        if (details.reason === 'escape-key') {
          // A tooltip is open on top of the dialog: Escape closes only the tooltip, as Radix's
          // tooltip did. Base UI's dialog and tooltip each close on the same Escape (measured), so
          // the dialog steps aside and lets the keypress reach the tooltip.
          // The same holds for a Radix popover, select or menu open on top of the dialog.
          if (tooltipWasOpen() || popupWasOpen()) {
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
            popupWasOpen() ||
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
    [dismissible, onEscapeKeyDown, onPointerDownOutside, onInteractOutside, onOpenChange],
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
        {...(overlayProps !== undefined && { overlayProps })}
        // Same Escape / outside-press rules as the desktop dialog (a Radix select open on top is
        // closed by the press, not the sheet).
        onOpenChange={handleOpenChange}
      >
        {children}
      </Drawer>
    );
  }

  // Use Dialog for desktop screens
  return (
    <XDialog {...(open !== undefined && { open })} modal={modal} onOpenChange={handleOpenChange}>
      {trigger && <DialogTrigger render={trigger as ReactElement} />}

      <DialogContent
        showCloseButton={false}
        // Follows the root's `modal`: tells assistive tech, and the composer's autofocus guard, that focus here is kept.
        {...(modal && { 'aria-modal': true })}
        // A non-modal window leaves the page clear unless the site asks for a light dim.
        showOverlay={backdrop ?? (modal || backdropClassName !== undefined)}
        {...((overlayProps !== undefined || backdropClassName !== undefined) && {
          overlayProps: {
            ...overlayProps,
            ...(backdropClassName !== undefined && { className: backdropClassName }),
          },
        })}
        {...(container !== undefined && { container })}
        {...(initialFocus !== undefined && { initialFocus })}
        {...(onCloseAutoFocus !== undefined && {
          finalFocus: (): boolean => {
            const event = new Event('focusScope.autoFocusOnUnmount', { cancelable: true });
            onCloseAutoFocus(event);
            return !event.defaultPrevented;
          },
        })}
        {...(style !== undefined && { style })}
        {...contentProps}
        data-testid={testId ?? 'dialog-content'}
        className={cn(
          // Compatibility, not look (see the REVIEW): the 250 call sites draw their own padding, gaps
          // and text size inside the dialog, so the popup's p-5, grid gap-4 and text-sm stay out of
          // their way until each site owns its layout. Text is 16px with the page's unitless 1.5
          // line-height: `text-base` would set an absolute 24px that unstyled labels inherit.
          'block p-0 text-[1rem] leading-normal',
          // The package popup's layer is z-50; a raised site lifts the popup only.
          zIndexClassName === 'z-50' ? undefined : zIndexClassName,
          size !== undefined && SIZE_CLASS[size],
          placement === 'top' && 'top-[14vh] translate-y-0',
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
        {/* A non-modal window does not own focus, so there is nothing to keep inside it. */}
        {modal && <KeepFocusInside />}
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
