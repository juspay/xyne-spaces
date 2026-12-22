import * as React from 'react';

import { globalClickTracker } from '../../../services/Analytics/globalClickTracker';

/**
 * Keeps a tracked Select's analytics exactly as Radix sent them.
 *
 * The global tracker reads `data-track-*` off the element that gets a DOM click. Radix never delivered
 * one to its trigger for a mouse press (the open list sets `pointer-events: none` on the page) or a
 * keyboard open (it cancels the key), only for a touch or pen tap; Base UI's trigger is a plain button,
 * so every way of opening clicks it. A row picked by press, drag and release made no click in Radix,
 * while Base UI commits that pick with a synthetic `click()` (detail 0).
 *
 * So a tracked trigger or row keeps its attributes, gains `data-track-managed` (the tracker skips it)
 * and reports itself here with the label the tracker would have computed.
 */

interface TrackedAttrs {
  'data-track-category'?: string | undefined;
  'data-track-name'?: string | undefined;
  'data-track-label'?: string | undefined;
  'data-track-metadata'?: string | undefined;
}

/** The handlers keep the caller's own event types (Base UI wraps React's), so they are read generically. */
interface WithHandlers extends TrackedAttrs {
  onClick?: ((event: never) => void) | undefined;
  onPointerDown?: ((event: never) => void) | undefined;
}

/** The caller's handler, called with the event it was given (its own type is only known at the call site). */
const caller = (
  handler: ((event: never) => void) | undefined,
): ((event: unknown) => void) | undefined => handler as ((event: unknown) => void) | undefined;

interface ClickLike {
  detail: number;
  currentTarget: HTMLElement;
}

/** The label order of the tracker's `getElementText`. */
function labelOf(element: HTMLElement, explicit: string | undefined): string {
  if (explicit) return explicit;
  const aria = element.getAttribute('aria-label');
  if (aria) return aria;
  const inner = element.innerText?.trim();
  if (inner && inner.length < 100) return inner;
  const text = element.textContent?.trim();
  if (text && text.length < 100) return text;
  const title = element.getAttribute('title');
  if (title) return title;
  return 'NO_LABEL_FOUND';
}

function report(element: HTMLElement, props: TrackedAttrs): void {
  const category = props['data-track-category'];
  const name = props['data-track-name'];
  if (!category || !name) return;
  let metadata: Record<string, unknown> | undefined;
  const raw = props['data-track-metadata'];
  if (raw) {
    try {
      metadata = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      metadata = undefined;
    }
  }
  globalClickTracker.trackManualEvent(
    category,
    name,
    labelOf(element, props['data-track-label']),
    metadata,
  );
}

const isTracked = (props: TrackedAttrs): boolean =>
  Boolean(props['data-track-category'] && props['data-track-name']);

/** Trigger: one event for a touch or pen tap only, as Radix sent. */
export function useTrackedTrigger<P extends WithHandlers>(props: P): P {
  const pointer = React.useRef('mouse');
  if (!isTracked(props)) return props;
  const next = {
    ...props,
    'data-track-managed': '',
    onPointerDown: (event: { pointerType: string }) => {
      pointer.current = event.pointerType;
      caller(props.onPointerDown)?.(event);
    },
    onClick: (event: ClickLike) => {
      caller(props.onClick)?.(event);
      // A keyboard open is a click with no pointer (detail 0), which Radix cancelled before it clicked.
      if (event.detail > 0 && pointer.current !== 'mouse') report(event.currentTarget, props);
    },
  };
  return next as P;
}

/** Row: one event for a real click or tap; the click Base UI makes after a drag-release is ignored. */
export function useTrackedItem<P extends WithHandlers>(props: P): P {
  if (!isTracked(props)) return props;
  const next = {
    ...props,
    'data-track-managed': '',
    onClick: (event: ClickLike) => {
      caller(props.onClick)?.(event);
      if (event.detail > 0) report(event.currentTarget, props);
    },
  };
  return next as P;
}
