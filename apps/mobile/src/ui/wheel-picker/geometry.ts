import { DURATION, TEXT_STEPS } from '@/src/design-system/tokens';

/*
 * A wheel shows five rows. The middle one is the value, marked by two accent
 * lines; the others roll away toward the edges as if printed on a drum:
 * squashed in height, a little narrower, drawn in toward the middle, and
 * fading out as they near the edge.
 */

export const WHEEL_VISIBLE_ROWS = 5;
export const WHEEL_HEIGHT = 42 * WHEEL_VISIBLE_ROWS;
export const WHEEL_TEXT_SIZE = TEXT_STEPS.h3.size;
/** A row's pitch: the column fits five rows' text and the gaps between them. */
export const WHEEL_ROW_HEIGHT = (WHEEL_HEIGHT + WHEEL_TEXT_SIZE) / WHEEL_VISIBLE_ROWS;
export const WHEEL_LINE_WIDTH = 2;

/** Rows within this many of the value are mounted; enough for the JS thread to fall behind a fling. */
export const WHEEL_RENDER_MARGIN = 8;

const HALF = WHEEL_HEIGHT / 2;
/** How far in from each edge the fade reaches, and how strong it is at the edge itself. */
const FADE_LENGTH = (WHEEL_HEIGHT - WHEEL_TEXT_SIZE) / 2;
const FADE_STRENGTH = 0.9;

/**
 * The cubic bézier (0, 0.5) (0.5, 1): how a row's size follows its place
 * between the middle and the edge, holding near full size and then falling
 * away. Solved for x by bisection, which is exact enough in 20 steps.
 */
function edgeEase(x: number): number {
  'worklet';
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const coordinate = (t: number, p1: number, p2: number): number =>
    3 * (1 - t) * (1 - t) * t * p1 + 3 * (1 - t) * t * t * p2 + t * t * t;
  let low = 0;
  let high = 1;
  let t = x;
  for (let step = 0; step < 20; step++) {
    t = (low + high) / 2;
    if (coordinate(t, 0, 0.5) < x) low = t;
    else high = t;
  }
  return coordinate(t, 0.5, 1);
}

export type RowVisual = {
  translateY: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
};

/**
 * How a row looks with its centre at `centreY`, measured from the column's top:
 * full size in the middle, rolled away toward either edge.
 */
export function rowVisualAt(centreY: number): RowVisual {
  'worklet';
  const towardEdge = centreY < HALF ? centreY / HALF : (WHEEL_HEIGHT - centreY) / HALF;
  const p = edgeEase(Math.min(Math.max(towardEdge, 0), 1));
  // Drawn in toward the middle as it squashes, so the rows close up like a drum's.
  const pull = (1 - p) * WHEEL_TEXT_SIZE;
  const edgeDistance = Math.max(Math.min(centreY, WHEEL_HEIGHT - centreY), 0);
  const fade = 1 - FADE_STRENGTH * (1 - Math.min(edgeDistance / FADE_LENGTH, 1));
  return {
    translateY: centreY < HALF ? pull : -pull,
    scaleX: 0.8 + 0.2 * p,
    scaleY: p,
    opacity: fade * Math.min(p / 0.1, 1),
  };
}

/** Where row `index` sits, its centre from the column's top, when the wheel is at `offset`. */
export function rowCentreY(index: number, offset: number): number {
  'worklet';
  return HALF + index * WHEEL_ROW_HEIGHT - offset;
}

/*
 * Letting go. A fling carries on the way it was going and slows to a stop on a
 * row: the row is picked first, from how far a fling of that speed would
 * coast, and then one easing curve takes the wheel there, starting at the
 * finger's own speed so there is no seam at the release.
 */

/** How far a fling coasts, in seconds of its release speed. */
const FLING_REACH = 0.3;
/** Below this (px/s), letting go is not a fling: the wheel just settles on the nearest row. */
const FLING_MIN_SPEED = 60;
const SETTLE_DURATION = DURATION.slow;
const FLING_MIN_DURATION = 250;
const FLING_MAX_DURATION = 1400;
/** The fling's curve, an ease-out of power 4, sets off at four times its average speed. */
const FLING_EASE_START_SLOPE = 4;

export type WheelLanding = {
  index: number;
  duration: number;
  fling: boolean;
};

/** Where a wheel let go at `offset` with `velocity` (px/s, positive toward later rows) comes to rest. */
export function landingFor(offset: number, velocity: number, lastIndex: number): WheelLanding {
  'worklet';
  const speed = Math.abs(velocity);
  const fling = speed >= FLING_MIN_SPEED;
  const reach = fling ? velocity * FLING_REACH : 0;
  const index = Math.min(
    Math.max(Math.round((offset + reach) / WHEEL_ROW_HEIGHT), 0),
    Math.max(lastIndex, 0),
  );
  const distance = Math.abs(index * WHEEL_ROW_HEIGHT - offset);
  if (!fling || distance < 1) return { index, duration: SETTLE_DURATION, fling: false };
  const duration = ((distance * FLING_EASE_START_SLOPE) / speed) * 1000;
  return {
    index,
    duration: Math.min(Math.max(duration, FLING_MIN_DURATION), FLING_MAX_DURATION),
    fling: true,
  };
}
