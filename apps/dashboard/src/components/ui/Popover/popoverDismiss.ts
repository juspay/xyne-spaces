import type { Popover as BasePopover } from '@base-ui/react/popover';

/** Radix' outside-press events carry the original DOM event in `detail`. */
export type OutsideEvent = CustomEvent<{ originalEvent: Event | undefined }>;

export interface DismissHandlers {
  onEscapeKeyDown?: ((event: KeyboardEvent) => void) | undefined;
  onPointerDownOutside?: ((event: OutsideEvent) => void) | undefined;
  onFocusOutside?: ((event: OutsideEvent) => void) | undefined;
  onInteractOutside?: ((event: OutsideEvent) => void) | undefined;
}

/**
 * Radix let a call site veto a dismissal by calling `preventDefault` on the event it was handed.
 * Base UI reports the reason of a close and lets it be cancelled, so rebuild those events and cancel
 * the close when a handler vetoed it. Returns true when the close was cancelled.
 */
export function vetoDismissal(
  details: BasePopover.Root.ChangeEventDetails,
  handlers: DismissHandlers,
): boolean {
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
  if (details.reason === 'escape-key' && handlers.onEscapeKeyDown) {
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    handlers.onEscapeKeyDown(event);
    prevented = event.defaultPrevented;
  } else if (details.reason === 'outside-press' || details.reason === 'focus-out') {
    const handler =
      details.reason === 'outside-press' ? handlers.onPointerDownOutside : handlers.onFocusOutside;
    if (handler) {
      const event = outside('popover.outside');
      handler(event);
      prevented = event.defaultPrevented;
    }
    if (!prevented && handlers.onInteractOutside) {
      const event = outside('popover.interactOutside');
      handlers.onInteractOutside(event);
      prevented = event.defaultPrevented;
    }
  }
  if (prevented) details.cancel();
  return prevented;
}

/**
 * Base UI closes on Escape from a bubble-phase document listener (Radix listened in capture), so a
 * field inside the popover whose onKeyDown calls stopPropagation swallows it. Watch the event from
 * capture; when it never reached the document and wasn't handled, run the site's onEscapeKeyDown
 * veto and close the popover directly. Nothing is dispatched, so the app's other Escape listeners
 * (which those fields stopped on purpose) stay untouched.
 */
export function closeOnStoppedEscape(
  event: { key: string; nativeEvent: KeyboardEvent; currentTarget: HTMLElement },
  close: () => void,
  onEscapeKeyDown?: (event: KeyboardEvent) => void,
): void {
  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
  const native = event.nativeEvent;
  const popup = event.currentTarget;
  // Events from a portalled child popover bubble through React but belong to that child.
  if (!(native.target instanceof Node) || !popup.contains(native.target)) return;
  let reached = false;
  const mark = (): void => {
    reached = true;
  };
  document.addEventListener('keydown', mark, { once: true });
  setTimeout(() => {
    document.removeEventListener('keydown', mark);
    if (reached || native.defaultPrevented || !popup.isConnected) return;
    if (onEscapeKeyDown) {
      const veto = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      onEscapeKeyDown(veto);
      if (veto.defaultPrevented) return;
    }
    close();
  }, 0);
}
