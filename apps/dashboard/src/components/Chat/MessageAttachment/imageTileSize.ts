export type ImageTileSize = { width: number; height: number; crop: boolean };

export const GROUP_TILE_HEIGHT = 188;
export const GROUP_TILE_MIN_RATIO = 3 / 4;
export const GROUP_TILE_MAX_RATIO = 4 / 3;
export const SINGLE_IMAGE_MAX_WIDTH = 480;
export const SINGLE_IMAGE_MAX_HEIGHT = 360;

const isPositive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const getImageTileSize = (
  width: number | null | undefined,
  height: number | null | undefined,
  inGroup: boolean,
): ImageTileSize => {
  const known = isPositive(width) && isPositive(height);
  if (inGroup || !known) {
    const ratio = known ? width / height : GROUP_TILE_MAX_RATIO;
    const clamped = Math.min(GROUP_TILE_MAX_RATIO, Math.max(GROUP_TILE_MIN_RATIO, ratio));
    return {
      width: Math.round(clamped * GROUP_TILE_HEIGHT),
      height: GROUP_TILE_HEIGHT,
      crop: true,
    };
  }
  const scale = Math.min(1, SINGLE_IMAGE_MAX_WIDTH / width, SINGLE_IMAGE_MAX_HEIGHT / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    crop: false,
  };
};
