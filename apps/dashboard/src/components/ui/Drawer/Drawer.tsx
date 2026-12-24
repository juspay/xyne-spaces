import React, { ReactElement, ReactNode, RefObject } from 'react';
import {
  Drawer as XDrawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from '@xyne/ui/components/drawer';
import { cn } from '../../../utils/classNames';
import { useNativeDrawerBridge } from '../../../hooks/useNativeDrawerBridge';
import { popupWasOpen, tooltipWasOpen } from '../overlayGuard';

/**
 * `data-*` attributes for the area around an overlay, e.g. `data-track-name` for click analytics, and an
 * `aria-label` (the click tracker reads it as the event label, since the backdrop has no text of its own).
 */
export type OverlayDataProps = Record<`data-${string}`, string> & { 'aria-label'?: string };

export interface DrawerChangeDetails {
  reason: string;
  event: Event;
  cancel: () => void;
  allowPropagation: () => void;
}

export interface DrawerProps {
  trigger?: ReactNode;
  children: ReactNode;
  open?: boolean;
  /** The second argument is Base UI's change details, so a caller can cancel a dismiss it wants to veto. */
  onOpenChange?: (open: boolean, details?: DrawerChangeDetails) => void;
  title?: ReactNode;
  description?: ReactNode;
  focusRef?: RefObject<HTMLElement | null>;
  /** Merged onto the scroll wrapper around `children`. */
  bodyClassName?: string;
  /** `data-*` attributes for the area outside the sheet, so a tap on the backdrop can be tracked. */
  overlayProps?: OverlayDataProps;
}

/**
 * Drawer Component
 *
 * The phone bottom sheet, built on the @xyne/ui Drawer (Base UI): drag the sheet down to close it,
 * and the React Native shell's back button closes it through `useNativeDrawerBridge`.
 *
 * @example
 * // Simple usage
 * <Drawer trigger={<button>Open</button>}>
 *   <p>Drawer content</p>
 * </Drawer>
 *
 * @example
 * // Controlled
 * <Drawer open={isOpen} onOpenChange={setIsOpen}>
 *   <p>Content</p>
 * </Drawer>
 */
export const Drawer = ({
  trigger,
  children,
  open,
  onOpenChange,
  title,
  description,
  focusRef,
  bodyClassName,
  overlayProps,
}: DrawerProps): React.ReactElement => {
  useNativeDrawerBridge({ open, onOpenChange });

  return (
    <XDrawer
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && {
        onOpenChange: (next, details) => {
          // Escape with a popup or tooltip open closes that, not the sheet; a press outside the sheet
          // that lands on an open popup is the popup's own dismiss. Every other close (the close button,
          // a swipe, the shell's back button through `useNativeDrawerBridge`, code) goes through.
          if (!next) {
            if (details.reason === 'escape-key' && (tooltipWasOpen() || popupWasOpen())) {
              details.cancel();
              details.allowPropagation();
              return;
            }
            if (details.reason === 'outside-press' && popupWasOpen()) {
              details.cancel();
              return;
            }
          }
          onOpenChange(next, details as DrawerChangeDetails);
        },
      })}
      modal
      swipeDirection='down'
    >
      {trigger && <DrawerTrigger render={trigger as ReactElement} />}

      <DrawerContent
        {...(overlayProps !== undefined && { overlayProps })}
        {...(focusRef !== undefined && { initialFocus: focusRef })}
        // Styling-only, kept so the phone sheet looks as today until the user rules on the Drawer's
        // look (listed in the REVIEW): background, 20px top corners, no top border, 96dvh cap, text size (16px with the page's unitless 1.5 line-height:
        // text-base would set an absolute 24px that every unstyled label inherits).
        className={cn(
          'bottom-0 left-0 right-0 bg-background text-[1rem] leading-normal text-foreground',
          'data-[swipe-direction=down]:rounded-t-[20px] data-[swipe-direction=down]:border-t-0',
          'data-[swipe-axis=y]:[--drawer-content-max-height:96dvh]',
        )}
      >
        {/* Drag handle */}
        <div className='mx-auto mt-4 h-2 w-[100px] shrink-0 rounded-full bg-muted-foreground/30' />

        <div className={cn('min-h-0 flex-1 overflow-auto', bodyClassName)}>
          {/* Hidden title and description for accessibility */}
          {title && <DrawerTitle className='sr-only'>{title}</DrawerTitle>}
          {description && <DrawerDescription className='sr-only'>{description}</DrawerDescription>}

          {/* Content */}
          <div>{children}</div>
        </div>
      </DrawerContent>
    </XDrawer>
  );
};

Drawer.displayName = 'Drawer';
