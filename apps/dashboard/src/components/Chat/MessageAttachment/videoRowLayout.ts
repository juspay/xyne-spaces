export type VideoSize = { width?: number | null | undefined; height?: number | null | undefined };

export type VideoRowItem<T> = { video: T; ratio: number; minWidth: number; maxWidth: number };

export type VideoRowLayout<T> = { items: VideoRowItem<T>[]; maxWidth: number };

export const VIDEO_ROW_MIN_HEIGHT = 188;
export const VIDEO_ROW_MAX_HEIGHT = 360;
export const SINGLE_VIDEO_MAX_WIDTH = 480;
export const VIDEO_ROW_GAP = 8;
export const DEFAULT_VIDEO_RATIO = 16 / 9;
const MIN_VIDEO_RATIO = 1 / 2;
const MAX_VIDEO_RATIO = 5 / 2;

const isPositive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const getVideoRatio = ({ width, height }: VideoSize): number =>
  isPositive(width) && isPositive(height)
    ? Math.min(MAX_VIDEO_RATIO, Math.max(MIN_VIDEO_RATIO, width / height))
    : DEFAULT_VIDEO_RATIO;

export const getVideoRowLayout = <T extends VideoSize>(videos: T[]): VideoRowLayout<T> => {
  const items = videos.map(video => {
    const ratio = getVideoRatio(video);
    return {
      video,
      ratio,
      minWidth: Math.round(ratio * VIDEO_ROW_MIN_HEIGHT),
      maxWidth: Math.round(ratio * VIDEO_ROW_MAX_HEIGHT),
    };
  });
  const rowWidth = items.reduce((sum, item) => sum + item.maxWidth, 0);
  const gaps = VIDEO_ROW_GAP * Math.max(0, items.length - 1);
  const maxWidth =
    items.length === 1 ? Math.min(rowWidth, SINGLE_VIDEO_MAX_WIDTH) : rowWidth + gaps;
  return { items, maxWidth };
};
