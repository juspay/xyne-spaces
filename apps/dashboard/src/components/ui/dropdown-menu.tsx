import * as React from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { cn } from '../../utils/classNames';

/** A dialog or sheet (package Dialog or Drawer) that is up when the menu finishes closing. */
const OPENED_OVERLAY_SELECTOR = '[data-slot="dialog-content"], [data-slot="drawer-popup"]';

const overlaysNow = (): Set<Element> => new Set(document.querySelectorAll(OPENED_OVERLAY_SELECTOR));

/**
 * Whether a dialog or sheet appeared after the menu opened. Only then does focus belong to it rather
 * than to the menu's trigger: a menu living inside an overlay that was already open keeps Radix's
 * focus return.
 */
const overlayOpenedSince = (before: Set<Element>): boolean => {
  for (const overlay of overlaysNow()) if (!before.has(overlay)) return true;
  return false;
};

/**
 * For a menu built straight on `@radix-ui/react-dropdown-menu` whose items can open a dialog or sheet:
 * put `onOpenChange` on the Root and `onCloseAutoFocus` on the Content (what `DropdownMenuContent`
 * below does for every menu that uses it).
 */
const useOverlayFocusHandoff = (): {
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
} => {
  const before = React.useRef<Set<Element>>(new Set());
  return {
    onOpenChange: (open: boolean): void => {
      if (open) before.current = overlaysNow();
    },
    onCloseAutoFocus: (event: Event): void => {
      if (!event.defaultPrevented && overlayOpenedSince(before.current)) event.preventDefault();
    },
  };
};

/** The overlays that were up when the enclosing menu opened, for its items (see DropdownMenuItem). */
const MenuOverlaysContext = React.createContext<React.RefObject<Set<Element>> | null>(null);

const DropdownMenu = DropdownMenuPrimitive.Root;

const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
const DropdownMenuSub = DropdownMenuPrimitive.Sub;

const DropdownMenuContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>
>(({ className, sideOffset = 4, onCloseAutoFocus, ...props }, ref) => {
  // The dialogs and sheets that were already up when this menu opened (a menu inside a settings dialog).
  const overlaysAtOpen = React.useRef<Set<Element>>(new Set());
  React.useEffect(() => {
    overlaysAtOpen.current = overlaysNow();
  }, []);
  return (
    <DropdownMenuPrimitive.Portal>
      <MenuOverlaysContext.Provider value={overlaysAtOpen}>
        <DropdownMenuPrimitive.Content
          ref={ref}
          sideOffset={sideOffset}
          onCloseAutoFocus={event => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented) return;
            // An item that opened a dialog or sheet: focus belongs to the new overlay, not back on the
            // menu's trigger. A menu living inside an overlay that was already open keeps Radix's
            // focus return.
            if (overlayOpenedSince(overlaysAtOpen.current)) event.preventDefault();
          }}
          className={cn(
            'z-60 min-w-32 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md',
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
            className,
          )}
          {...props}
        />
      </MenuOverlaysContext.Provider>
    </DropdownMenuPrimitive.Portal>
  );
});
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

const DropdownMenuItem = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item> & {
    inset?: boolean;
  }
>(({ className, inset, onPointerLeave, ...props }, ref) => {
  const overlaysAtOpen = React.useContext(MenuOverlaysContext);
  return (
    <DropdownMenuPrimitive.Item
      ref={ref}
      className={cn(
        'relative flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden transition-colors focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50',
        inset && 'pl-8',
        className,
      )}
      onPointerLeave={event => {
        onPointerLeave?.(event);
        // The pointer leaves the item once the dialog it opened covers it, and Radix answers by
        // focusing the menu: that pulls focus out of the new dialog. Keep it where it is.
        if (
          !event.defaultPrevented &&
          overlaysAtOpen &&
          overlayOpenedSince(overlaysAtOpen.current)
        ) {
          event.preventDefault();
        }
      }}
      {...props}
    />
  );
});
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

const DropdownMenuSubTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <DropdownMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      'flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden focus:bg-accent data-[state=open]:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50',
      inset && 'pl-8',
      className,
    )}
    {...props}
  />
));
DropdownMenuSubTrigger.displayName = DropdownMenuPrimitive.SubTrigger.displayName;

const DropdownMenuSubContent = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.SubContent
    ref={ref}
    className={cn(
      'z-50 min-w-32 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md',
      'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
      'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
      className,
    )}
    {...props}
  />
));
DropdownMenuSubContent.displayName = DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuLabel = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', className)}
    {...props}
  />
));
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

const DropdownMenuSeparator = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.Separator
    ref={ref}
    className={cn('-mx-1 my-1 h-px bg-border', className)}
    {...props}
  />
));
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuContent,
  useOverlayFocusHandoff,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
};
