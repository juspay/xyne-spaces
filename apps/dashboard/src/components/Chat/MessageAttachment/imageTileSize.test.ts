import { describe, expect, it } from 'vitest';
import { getImageTileSize } from './imageTileSize';

describe('getImageTileSize', () => {
  it('gives every image in a group the same height', () => {
    expect(getImageTileSize(1200, 600, true)).toEqual({ width: 251, height: 188, crop: true });
    expect(getImageTileSize(800, 800, true)).toEqual({ width: 188, height: 188, crop: true });
    expect(getImageTileSize(600, 1200, true)).toEqual({ width: 141, height: 188, crop: true });
  });

  it('caps very wide and very tall images in a group', () => {
    expect(getImageTileSize(1600, 500, true)?.width).toBe(251);
    expect(getImageTileSize(100, 4000, true)?.width).toBe(141);
  });

  it('uses a landscape tile when a grouped image has no size', () => {
    expect(getImageTileSize(null, null, true)).toEqual({ width: 251, height: 188, crop: true });
    expect(getImageTileSize(0, 300, true)?.width).toBe(251);
  });

  it('keeps a single image whole and fits it in the box', () => {
    expect(getImageTileSize(1200, 600, false)).toEqual({ width: 480, height: 240, crop: false });
    expect(getImageTileSize(600, 1200, false)).toEqual({ width: 180, height: 360, crop: false });
  });

  it('never enlarges a small single image', () => {
    expect(getImageTileSize(120, 80, false)).toEqual({ width: 120, height: 80, crop: false });
  });

  it('gives a single image with no size a landscape tile until it loads', () => {
    expect(getImageTileSize(undefined, 400, false)).toEqual({
      width: 251,
      height: 188,
      crop: true,
    });
    expect(getImageTileSize(Number.NaN, 400, false)).toEqual({
      width: 251,
      height: 188,
      crop: true,
    });
  });
});
