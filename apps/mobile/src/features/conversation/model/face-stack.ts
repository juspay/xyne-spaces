import type { AvatarRect } from '@/src/ui/avatar/avatar.geometry';

/**
 * The holes each item of a row of overlapping faces is cut under, in its own
 * box. Items sit `size - overlap` apart and paint left to right, so every one
 * but the last lies under the next: its hole is that next item grown by
 * `gap`, its corners rounded to match. `withMore` adds the "+N" tile as the
 * last item, which the last face then lies under.
 */
export function stackFaceHoles(
  count: number,
  size: number,
  overlap: number,
  gap: number,
  radius: number,
  withMore: boolean,
): AvatarRect[][] {
  const items = count + (withMore ? 1 : 0);
  const next: AvatarRect = {
    x: size - overlap - gap,
    y: -gap,
    width: size + gap * 2,
    height: size + gap * 2,
    radius: radius + gap,
  };
  return Array.from({ length: items }, (_, index) => (index < items - 1 ? [next] : []));
}

/**
 * A round dot hanging `offset` past a tile's top-right corner (a negative
 * offset hangs it outside), and the hole the tile is cut under: the dot grown
 * by `gap`, so the gap shows whatever lies behind.
 */
export function cornerDotLayout(
  tileSize: number,
  dotSize: number,
  offset: number,
  gap: number,
): { dot: AvatarRect; hole: AvatarRect } {
  const dot: AvatarRect = {
    x: tileSize - offset - dotSize,
    y: offset,
    width: dotSize,
    height: dotSize,
    radius: dotSize / 2,
  };
  const hole: AvatarRect = {
    x: dot.x - gap,
    y: dot.y - gap,
    width: dotSize + gap * 2,
    height: dotSize + gap * 2,
    radius: dotSize / 2 + gap,
  };
  return { dot, hole };
}
