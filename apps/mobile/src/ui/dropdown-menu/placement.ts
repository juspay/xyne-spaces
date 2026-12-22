import { MENU_BOTTOM_MARGIN, MENU_SCREEN_MARGIN } from './constants';

export type Rect = { x: number; y: number; width: number; height: number };

/** Which side of the trigger the menu lines up with. */
export type MenuAlign = 'start' | 'end';

/**
 * Where the open menu sits, and the corner it grows from: the one it shares
 * with the trigger. Everything inside the menu hangs from that corner.
 */
export type MenuPlacement = {
  rect: Rect;
  horizontal: 'left' | 'right';
  vertical: 'top' | 'bottom';
};

type PlaceMenuInput = {
  trigger: Rect;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  insetTop: number;
  insetBottom: number;
  align: MenuAlign;
};

/**
 * The menu opens over its trigger, from the trigger's top corner on the
 * aligned side, and grows down. Where there is no room below, it grows up from
 * the trigger's bottom corner instead. It is kept on screen either way.
 */
export function placeMenu({
  trigger,
  width,
  height,
  screenWidth,
  screenHeight,
  insetTop,
  insetBottom,
  align,
}: PlaceMenuInput): MenuPlacement {
  const horizontal = align === 'end' ? 'right' : 'left';
  const alignedX = align === 'end' ? trigger.x + trigger.width - width : trigger.x;
  // A trigger may sit nearer an edge than the margins; a menu flush with it may too.
  const rightEdge = Math.max(screenWidth - MENU_SCREEN_MARGIN, trigger.x + trigger.width);
  const x = clamp(alignedX, MENU_SCREEN_MARGIN, rightEdge - width);

  const top = Math.min(insetTop + MENU_SCREEN_MARGIN, trigger.y);
  const bottom = Math.max(
    screenHeight - insetBottom - MENU_BOTTOM_MARGIN,
    trigger.y + trigger.height,
  );
  const fitsBelow = trigger.y + height <= bottom;
  const vertical = fitsBelow ? 'top' : 'bottom';
  const anchoredY = fitsBelow ? trigger.y : trigger.y + trigger.height - height;
  const y = clamp(anchoredY, top, bottom - height);

  return { rect: { x, y, width, height }, horizontal, vertical };
}

/** Within `[min, max]`; `min` wins when the range is empty (a menu taller than the screen). */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}
