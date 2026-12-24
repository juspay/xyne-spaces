/**
 * A click that reached the thread list through React but whose element is not inside the list's own
 * DOM: a viewer, menu or popover portalled to `<body>` from a message. React bubbles its events through
 * the component tree, so the list sees these clicks; it must not take focus for itself on them.
 */
export const isClickFromPortal = (list: HTMLElement, target: EventTarget | null): boolean =>
  target instanceof Node && !list.contains(target);
