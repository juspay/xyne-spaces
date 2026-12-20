import React, { CSSProperties, ReactNode, RefObject } from 'react';
import {
  Drawer as XDrawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from '@xyne/ui/components/drawer';
import { popupWasOpen, tooltipWasOpen } from '../overlayGuard';
import type { OverlayDataProps } from '../Drawer/Drawer';

export interface SideSheetChangeDetails {
  reason: string;
  event: Event;
  cancel: () => void;
  allowPropagation: () => void;
}

export interface SideSheetProps {
  open: boolean;
  /** The second argument is Base UI's change details, so a caller can cancel a dismiss it wants to veto. */
  onOpenChange: (open: boolean, details?: SideSheetChangeDetails) => void;
  /** Read by screen readers only; the sheet's own header draws the visible title. */
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** CSS width of the sheet, e.g. `min(100%, 42rem)`. Defaults to the package's 75% (24rem from `sm`). */
  width?: string;
  focusRef?: RefObject<HTMLElement | null>;
  /** Merged onto the sheet popup. */
  className?: string;
  /** `data-*` attributes (e.g. `data-track-name`) for the area outside the sheet, so a click there can be tracked. */
  overlayProps?: OverlayDataProps;
}

/**
 * SideSheet Component
 *
 * A modal panel that slides in from the right edge, over a scrim: focus is trapped, Escape and a
 * press outside close it. Built on the @xyne/ui Drawer (Base UI) with a right swipe direction, so it
 * also closes by touch swipe. A docked, non-modal panel is not a SideSheet.
 *
 * @example
 * <SideSheet open={open} onOpenChange={setOpen} title='Run details' width='min(100%, 32rem)'>
 *   <Details />
 * </SideSheet>
 */
export const SideSheet = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  width,
  focusRef,
  className,
  overlayProps,
}: SideSheetProps): React.ReactElement => (
  <XDrawer
    open={open}
    onOpenChange={(next, details) => {
      // Escape with a popup or tooltip open closes that, not the sheet; a press outside the sheet
      // that lands on an open popup is the popup's own dismiss. Every other close goes through.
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
      onOpenChange(next, details as SideSheetChangeDetails);
    }}
    modal
    swipeDirection='right'
  >
    <DrawerContent
      {...(overlayProps !== undefined && { overlayProps })}
      {...(focusRef !== undefined && { initialFocus: focusRef })}
      {...(width !== undefined && {
        style: { '--drawer-content-width': width } as CSSProperties,
      })}
      {...(className !== undefined && { className })}
    >
      <DrawerTitle className='sr-only'>{title}</DrawerTitle>
      {description && <DrawerDescription className='sr-only'>{description}</DrawerDescription>}
      {children}
    </DrawerContent>
  </XDrawer>
);

SideSheet.displayName = 'SideSheet';
