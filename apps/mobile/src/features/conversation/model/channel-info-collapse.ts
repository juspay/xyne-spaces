/**
 * How the info screen's header folds as it scrolls. All of it follows the
 * scroll offset, with no timing of its own, so these run on the UI thread in
 * the screen's animated styles.
 *
 * The header above the cards is 236 tall under the bar, in two zones:
 *   - the face zone (152): the face shrinks away, and the name and the line
 *     under it rise into the bar;
 *   - the actions zone (84): with the name in the bar, the plates fold away
 *     and the bar's backdrop comes in.
 * One zone finishes before the next starts.
 */

/** The face zone without a description; a description adds its height to it. */
export const COLLAPSE_FACE_ZONE = 152;
export const COLLAPSE_ACTIONS_ZONE = 84;

/** The face: 96 open, 24 when it has gone, its top 35 under the status bar open, 29 above the screen gone. */
const FACE_OPEN_SIZE = 96;
const FACE_GONE_SIZE = 24;
const FACE_OPEN_TOP = 35;
const FACE_GONE_TOP = -29;
/** The name is drawn 12% larger open than in the bar. */
const NAME_OPEN_GROWTH = 0.12;

function clamp01(value: number): number {
  'worklet';
  return Math.min(Math.max(value, 0), 1);
}

function lerp(from: number, to: number, progress: number): number {
  'worklet';
  return from + (to - from) * progress;
}

/**
 * Every function taking `faceZone` takes the face zone this screen has: 152,
 * plus the description's height when there is one, which rises with the name.
 */

/** 1 with the face open, 0 once it has gone: the face zone's worth of scroll. */
export function faceProgress(scrollY: number, faceZone: number): number {
  'worklet';
  return clamp01(1 - scrollY / faceZone);
}

/** 0 until the face has gone, then 1 over the next 84, as the plates fold and the backdrop comes in. */
export function barProgress(scrollY: number, faceZone: number): number {
  'worklet';
  return clamp01((scrollY - faceZone) / COLLAPSE_ACTIONS_ZONE);
}

export type FaceFrame = {
  /** The face's size. */
  size: number;
  /** Its top, from the top of the screen. */
  top: number;
  opacity: number;
};

/**
 * The face: it shrinks from 96 to 24 as it rises to just above the screen.
 * It fades over the second half, so it has gone before it reaches the top.
 */
export function faceFrame(progress: number, statusBarHeight: number): FaceFrame {
  'worklet';
  return {
    size: lerp(FACE_GONE_SIZE, FACE_OPEN_SIZE, progress),
    top: lerp(FACE_GONE_TOP, statusBarHeight + FACE_OPEN_TOP, progress),
    opacity: clamp01(progress * 2),
  };
}

/**
 * Where the name and the line under it start, from the top of the screen.
 * They hang under the shrinking face, so they rise slowly at first and then
 * quickly, into the bar: the name's top 8.3 under the status bar, the line's 31.
 */
function faceBottom(progress: number, statusBarHeight: number): number {
  'worklet';
  const size = lerp(FACE_GONE_SIZE, FACE_OPEN_SIZE, progress);
  return statusBarHeight + 7 + 28 * progress + (size + 8) * progress;
}

export function nameTop(progress: number, statusBarHeight: number): number {
  'worklet';
  return faceBottom(progress, statusBarHeight) + 1.3 + 7 * progress;
}

export function subtitleTop(progress: number, statusBarHeight: number): number {
  'worklet';
  return faceBottom(progress, statusBarHeight) + 24 + 11 * progress;
}

/** The name's scale against its open size: 1 open, 1 / 1.12 in the bar. */
export function nameScale(progress: number): number {
  'worklet';
  return (1 + NAME_OPEN_GROWTH * progress) / (1 + NAME_OPEN_GROWTH);
}

/** The open positions, for laying the header out before any scroll. */
export const FACE_OPEN = { size: FACE_OPEN_SIZE, top: FACE_OPEN_TOP } as const;
export function openNameTop(statusBarHeight: number): number {
  return nameTop(1, statusBarHeight);
}
export function openSubtitleTop(statusBarHeight: number): number {
  return subtitleTop(1, statusBarHeight);
}

/** The plates' room in their zone: 8 above them and 12 under, around their own 64. */
const PLATE_HEIGHT = 64;
const PLATES_ZONE_SPARE = COLLAPSE_ACTIONS_ZONE - PLATE_HEIGHT;
/** Too short to aim at: the plates stop taking touches. */
const PLATE_MIN_TOUCH_HEIGHT = 8;

/**
 * How far the plates have been held back under the bar: once the face has
 * gone they stop scrolling with the content and fold where they are, under the
 * bar, while the cards scroll on under them.
 */
export function platesPin(scrollY: number, faceZone: number): number {
  'worklet';
  // Folded away by the end of their zone: past it they need no holding.
  return Math.min(Math.max(0, scrollY - faceZone), COLLAPSE_ACTIONS_ZONE);
}

/** The plates' height as they fold from the bottom: 64 open, 0 once folded. */
export function plateHeight(scrollY: number, faceZone: number): number {
  'worklet';
  const left = Math.max(0, faceZone + COLLAPSE_ACTIONS_ZONE - scrollY);
  return Math.max(0, Math.min(COLLAPSE_ACTIONS_ZONE, left) - PLATES_ZONE_SPARE);
}

export function plateFold(height: number): number {
  'worklet';
  return height / PLATE_HEIGHT;
}

/** The plate's own surface goes last: it fades over the last 80% of the fold. */
export function plateSurfaceOpacity(fold: number): number {
  'worklet';
  return clamp01((fold - 0.2) / 0.8);
}

/** The icon and label go first: they fade over the first 60% of the fold. */
export function plateContentOpacity(fold: number): number {
  'worklet';
  return clamp01((fold - 0.4) / 0.6);
}

export function platesTakeTouches(height: number): boolean {
  'worklet';
  return height >= PLATE_MIN_TOUCH_HEIGHT;
}

/** Snap thresholds, in header left showing: under 44.4 it folds, over 135.6 it opens. */
const SNAP_FOLD_BELOW = 44.4;
const SNAP_OPEN_ABOVE = 135.6;

/**
 * The header rests in one of three states: open, folded to its plates (the
 * face gone), or fully folded. Let go between them and it settles in the
 * nearest; null where it already rests or the scroll is past the header.
 */
export function collapseSnapTarget(scrollY: number, faceZone: number): number | null {
  'worklet';
  const distance = faceZone + COLLAPSE_ACTIONS_ZONE;
  if (scrollY <= 0 || scrollY >= distance) return null;
  const left = distance - scrollY;
  const target = left < SNAP_FOLD_BELOW ? distance : left < SNAP_OPEN_ABOVE ? faceZone : 0;
  return Math.abs(target - scrollY) < 0.5 ? null : target;
}
