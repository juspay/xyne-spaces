import React, { CSSProperties, ReactNode, RefObject, useEffect, useState } from 'react';
import {
  Drawer as XDrawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from '@xyne/ui/components/drawer';
import { popupWasOpen, tooltipWasOpen } from '../overlayGuard';
import { Drawer, type OverlayDataProps } from '../Drawer/Drawer';
import { useOverlayEffect } from '../../../machines/stateMachine';
import { useScope } from '../../../shortcuts';

/** Below this width ui/Dialog renders its bottom drawer; SideSheet's `mobileVariant='drawer'` switches at the same point. */
const PHONE_BREAKPOINT = 600;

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
  /**
   * Layer of the sheet and its backdrop, e.g. `z-70` for a sheet that must open above a dialog.
   * Defaults to the package's `z-50`.
   */
  zIndexClassName?: string;
  /**
   * What a phone (< 600px, the width at which ui/Dialog switches too) gets. `'sheet'` (default) keeps the
   * side sheet at every width. `'drawer'` renders the same bottom drawer as ui/Dialog's
   * `mobileVariant='drawer'` (ui/Drawer: grab handle, swipe down to close); `width`, `className`
   * and `zIndexClassName` then apply to the desktop sheet only.
   */
  mobileVariant?: 'drawer' | 'sheet';
  /**
   * Claims the keyboard while open, as ui/Dialog does: the page's shortcuts stay out of the way and the
   * overlay state machine knows an overlay is up. Off by default, so existing sheets do not change.
   */
  claimKeyboard?: boolean;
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
  zIndexClassName = 'z-50',
  mobileVariant = 'sheet',
  claimKeyboard = false,
}: SideSheetProps): React.ReactElement => {
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    if (mobileVariant !== 'drawer') return undefined;
    const check = (): void => setIsPhone(window.innerWidth < PHONE_BREAKPOINT);
    check();
    window.addEventListener('resize', check);
    return (): void => window.removeEventListener('resize', check);
  }, [mobileVariant]);
  // Base UI only plays the enter transition when `open` flips after mount; a sheet that mounts already
  // open (`{show && <SideSheet open …/>}`) would appear in place. Render it closed for one frame
  // (two animation frames, so the closed state is painted) and then open it: the slide starts from
  // `data-starting-style`. A sheet that mounts closed is armed at once and behaves as before.
  const [armed, setArmed] = useState(!open);
  useEffect(() => {
    if (armed) return undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setArmed(true));
    });
    return (): void => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [armed]);
  useOverlayEffect(claimKeyboard && open);
  useScope('modal', claimKeyboard && open);

  if (mobileVariant === 'drawer' && isPhone) {
    return (
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        title={title}
        {...(description !== undefined && { description })}
        {...(focusRef !== undefined && { focusRef })}
        {...(overlayProps !== undefined && { overlayProps })}
      >
        {children}
      </Drawer>
    );
  }

  return (
    <XDrawer
      open={open && armed}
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
        {...(overlayProps !== undefined || zIndexClassName !== 'z-50'
          ? {
              overlayProps: {
                ...overlayProps,
                ...(zIndexClassName !== 'z-50' && { className: zIndexClassName }),
              },
            }
          : {})}
        {...(zIndexClassName !== 'z-50' && { viewportClassName: zIndexClassName })}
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
};

SideSheet.displayName = 'SideSheet';
