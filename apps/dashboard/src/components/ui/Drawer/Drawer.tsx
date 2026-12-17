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

export interface DrawerProps {
  trigger?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  focusRef?: RefObject<HTMLElement | null>;
  /** Merged onto the scroll wrapper around `children`. */
  bodyClassName?: string;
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
}: DrawerProps): React.ReactElement => {
  useNativeDrawerBridge({ open, onOpenChange });

  return (
    <XDrawer
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange: next => onOpenChange(next) })}
      modal
      swipeDirection='down'
    >
      {trigger && <DrawerTrigger render={trigger as ReactElement} />}

      <DrawerContent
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
