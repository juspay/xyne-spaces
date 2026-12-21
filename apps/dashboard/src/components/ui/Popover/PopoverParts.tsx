import * as React from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { Popover as UiPopover, PopoverContent, PopoverTrigger } from '@xyne/ui/components/popover';
import { cn } from '../../../utils/classNames';
import { useOverlayFocusHandoff } from '../dropdown-menu';
import {
  closeOnStoppedEscape,
  vetoDismissal,
  type DismissHandlers,
  type OutsideEvent,
} from './popoverDismiss';

/**
 * Radix-shaped parts (`Root`, `Trigger`, `Anchor`, `Portal`, `Content`, `Close`, `Arrow`) drawn with
 * `@xyne/ui`'s Popover (Base UI). The call sites that composed `@radix-ui/react-popover` directly keep
 * their markup and handlers and only change the import; the card look comes from the package, and the
 * dismiss, focus and anchor behaviour Radix had is rebuilt here, once, as in `ui/Popover`.
 */

interface PartsContext {
  anchor: React.MutableRefObject<{ getBoundingClientRect: () => DOMRect } | null>;
  handlers: React.MutableRefObject<
    DismissHandlers & {
      onOpenAutoFocus?: ((event: Event) => void) | undefined;
      onCloseAutoFocus?: ((event: Event) => void) | undefined;
    }
  >;
  handoff: ReturnType<typeof useOverlayFocusHandoff>;
  /** Whether a Trigger is mounted: with only an Anchor, Radix had nothing to return focus to. */
  hasTrigger: React.MutableRefObject<boolean>;
  actions: React.RefObject<BasePopover.Root.Actions | null>;
  pressedOutside: React.MutableRefObject<boolean>;
}

const Ctx = React.createContext<PartsContext | null>(null);

const useParts = (): PartsContext => {
  const ctx = React.useContext(Ctx);
  if (!ctx) throw new Error('Popover parts must be rendered inside Popover.Root');
  return ctx;
};

export interface RootProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  modal?: boolean;
}

export function Root({
  children,
  open,
  defaultOpen,
  onOpenChange,
  modal = false,
}: RootProps): React.ReactElement {
  const anchor = React.useRef<PartsContext['anchor']['current']>(null);
  const handlers = React.useRef<PartsContext['handlers']['current']>({});
  const hasTrigger = React.useRef(false);
  const actions = React.useRef<BasePopover.Root.Actions | null>(null);
  const pressedOutside = React.useRef(false);
  const handoff = useOverlayFocusHandoff();
  const { onOpenChange: noteOpened } = handoff;
  // A popover opened by its parent (controlled `open`) never calls onOpenChange(true).
  React.useEffect(() => {
    if (open) noteOpened(true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctx = React.useMemo(
    () => ({ anchor, handlers, handoff, hasTrigger, actions, pressedOutside }),
    [handoff],
  );
  return (
    <Ctx.Provider value={ctx}>
      <UiPopover
        actionsRef={actions}
        {...(open !== undefined && { open })}
        {...(defaultOpen !== undefined && { defaultOpen })}
        modal={modal}
        onOpenChange={(next: boolean, details: BasePopover.Root.ChangeEventDetails) => {
          if (!next && vetoDismissal(details, handlers.current)) return;
          // Radix never returned focus to the trigger after an interaction outside: the press moves it.
          pressedOutside.current =
            !next && (details.reason === 'outside-press' || details.reason === 'focus-out');
          handoff.onOpenChange(next);
          onOpenChange?.(next);
        }}
      >
        {children}
      </UiPopover>
    </Ctx.Provider>
  );
}

export interface TriggerProps extends Omit<React.ComponentProps<'button'>, 'ref'> {
  asChild?: boolean;
}

export function Trigger({ asChild, children, ...props }: TriggerProps): React.ReactElement {
  const { hasTrigger } = useParts();
  React.useEffect(() => {
    hasTrigger.current = true;
    return (): void => {
      hasTrigger.current = false;
    };
  }, [hasTrigger]);
  if (asChild && React.isValidElement(children)) {
    const child = children as React.ReactElement<Record<string, unknown>>;
    const id = (child.props as { id?: string }).id;
    return (
      <PopoverTrigger
        {...props}
        // Base UI keys the open trigger by this id; an id only on the rendered element leaves it unmatched.
        {...(id !== undefined && { id })}
        render={child}
        nativeButton={typeof child.type !== 'string' || child.type === 'button'}
      />
    );
  }
  return <PopoverTrigger {...props}>{children}</PopoverTrigger>;
}

export interface AnchorProps {
  asChild?: boolean;
  children?: React.ReactNode;
  virtualRef?: React.RefObject<{ getBoundingClientRect: () => DOMRect } | null>;
}

/** Positions the popover against this element (or a virtual one) instead of the trigger. */
export function Anchor({ asChild, children, virtualRef }: AnchorProps): React.ReactElement | null {
  const ctx = useParts();
  // Set while rendering, not in an effect: a popover that opens with its first render (`open`) reads
  // the anchor in that same pass, and a late anchor leaves it at the page's top-left corner.
  if (virtualRef) ctx.anchor.current = virtualRef.current;
  if (virtualRef) return null;
  const setNode = (node: HTMLElement | null): void => {
    ctx.anchor.current = node;
  };
  if (asChild && React.isValidElement(children)) {
    const child = children as React.ReactElement<{ ref?: React.Ref<HTMLElement> }>;
    const own = child.props.ref;
    return React.cloneElement(child, {
      ref: (node: HTMLElement | null) => {
        setNode(node);
        if (typeof own === 'function') own(node);
        else if (own) (own as React.MutableRefObject<HTMLElement | null>).current = node;
      },
    });
  }
  return <div ref={setNode}>{children}</div>;
}

/** The package content portals itself, so this only keeps the Radix markup valid. */
export function Portal({ children }: { children?: React.ReactNode }): React.ReactElement {
  return <>{children}</>;
}

/** Base UI draws no arrow in the package card, so the Radix arrow is dropped. */
export function Arrow(props: { className?: string; width?: number; height?: number }): null {
  void props;
  return null;
}

export interface CloseProps extends Omit<React.ComponentProps<'button'>, 'ref'> {
  asChild?: boolean;
}

export function Close({ asChild, children, ...props }: CloseProps): React.ReactElement {
  if (asChild && React.isValidElement(children)) {
    return (
      <BasePopover.Close
        {...props}
        render={children as React.ReactElement<Record<string, unknown>>}
      />
    );
  }
  return <BasePopover.Close {...props}>{children}</BasePopover.Close>;
}

type PackageContentProps = React.ComponentProps<typeof PopoverContent>;

export interface ContentProps extends Omit<
  React.ComponentProps<'div'>,
  | 'ref'
  | 'onFocus'
  | 'onBlur'
  | 'onAnimationStart'
  | 'onAnimationEnd'
  | 'onDragStart'
  | 'onDrag'
  | 'onDragEnd'
> {
  side?: PackageContentProps['side'];
  align?: PackageContentProps['align'];
  sideOffset?: number;
  alignOffset?: number;
  avoidCollisions?: boolean;
  collisionBoundary?: PackageContentProps['collisionBoundary'];
  collisionPadding?: PackageContentProps['collisionPadding'];
  arrowPadding?: number;
  sticky?: 'partial' | 'always';
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: OutsideEvent) => void;
  onFocusOutside?: (event: OutsideEvent) => void;
  onInteractOutside?: (event: OutsideEvent) => void;
  ref?: React.Ref<HTMLDivElement>;
}

export function Content({
  side,
  align = 'center',
  sideOffset = 0,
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
  ...props
}: ContentProps): React.ReactElement {
  const ctx = useParts();
  // The root decides dismissals, so it reads the handlers of the content that is mounted.
  ctx.handlers.current = {
    onEscapeKeyDown,
    onPointerDownOutside,
    onFocusOutside,
    onInteractOutside,
    onOpenAutoFocus,
    onCloseAutoFocus,
  };
  const initialFocus = onOpenAutoFocus
    ? (): boolean => {
        const event = new Event('popover.openAutoFocus', { cancelable: true });
        onOpenAutoFocus(event);
        return !event.defaultPrevented;
      }
    : undefined;
  return (
    <PopoverContent
      {...(side !== undefined && { side })}
      align={align}
      sideOffset={sideOffset}
      {...(alignOffset !== undefined && { alignOffset })}
      {...(initialFocus !== undefined && { initialFocus })}
      finalFocus={() => {
        const event = new Event('popover.closeAutoFocus', { cancelable: true });
        onCloseAutoFocus?.(event);
        ctx.handoff.onCloseAutoFocus(event);
        // Anchor only (an input the popover hangs off): focus is the site's to place; handing it
        // back to the input would re-open a list its onFocus opens.
        if (!ctx.hasTrigger.current || ctx.pressedOutside.current) return false;
        // An input living inside the trigger (a search field that opens its own list) keeps focus: Radix's
        // trigger focus was a no-op on the non-focusable wrapper, Base UI would pull focus onto it.
        const active = document.activeElement;
        if (
          active?.matches('input, textarea, [contenteditable]') &&
          active.closest('[data-slot="popover-trigger"]')
        )
          return false;
        return !event.defaultPrevented;
      }}
      collisionPadding={collisionPadding}
      arrowPadding={arrowPadding}
      sticky={sticky === 'always'}
      {...(collisionBoundary !== undefined && { collisionBoundary })}
      {...(ctx.anchor.current !== null && { anchor: () => ctx.anchor.current })}
      {...(!avoidCollisions && { collisionAvoidance: { side: 'none', align: 'none' } })}
      {...props}
      onKeyDownCapture={(event: React.KeyboardEvent<HTMLDivElement>) => {
        props.onKeyDownCapture?.(event);
        closeOnStoppedEscape(event, () => ctx.actions.current?.close(), onEscapeKeyDown);
      }}
      // A Radix modal underneath (Cmd+K) sets pointer-events: none on the body, which a portalled popup inherits.
      className={cn('pointer-events-auto', props.className)}
    />
  );
}
