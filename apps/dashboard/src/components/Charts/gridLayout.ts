import {
  QueryVisualizationType,
  defaultSizeFor,
  nextOpenPosition as sharedNextOpenPosition,
  parsePosition as sharedParsePosition,
  serializePosition,
  type GridPosition,
} from '@xyne/shared';
import { DEFAULT_TILE_W, DEFAULT_TILE_H, MIN_TILE_W, MIN_TILE_H } from './gridConstants';

// Grid geometry lives in @xyne/shared (tileLayout); re-exported here for the analytics grid.
export { defaultSizeFor, serializePosition, type GridPosition };

export function defaultSizeForVisualType(visualType: string | null | undefined): {
  w: number;
  h: number;
} {
  if (!visualType) return { w: DEFAULT_TILE_W, h: DEFAULT_TILE_H };
  const enumValues = Object.values(QueryVisualizationType) as string[];
  if (enumValues.includes(visualType)) {
    return defaultSizeFor(visualType as QueryVisualizationType);
  }
  return { w: DEFAULT_TILE_W, h: DEFAULT_TILE_H };
}

// Stricter than the shared parser: additionally rejects react-grid-layout's
// default 1×1 placeholder sizes and other sub-minimum footprints.
export function parsePosition(raw: string): GridPosition | null {
  const pos = sharedParsePosition(raw);
  if (!pos || pos.w < MIN_TILE_W || pos.h < MIN_TILE_H) return null;
  return pos;
}

export function nextOpenPosition(
  existingPositionStrings: ReadonlyArray<string>,
  size: { w: number; h: number },
): GridPosition {
  // Placeholder-sized tiles don't count as obstacles.
  const valid = existingPositionStrings.filter(raw => parsePosition(raw) !== null);
  return sharedNextOpenPosition(valid, size);
}
