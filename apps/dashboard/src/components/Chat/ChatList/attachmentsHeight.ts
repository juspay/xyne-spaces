import { getImageTileSize, GROUP_TILE_HEIGHT } from '../MessageAttachment/imageTileSize';
import {
  getVideoRowLayout,
  VIDEO_ROW_GAP,
  VIDEO_ROW_MAX_HEIGHT,
} from '../MessageAttachment/videoRowLayout';
import {
  FILE_CHIP_GRID_GAP,
  FILE_CHIP_GRID_MAX_WIDTH,
  FILE_CHIP_MIN_WIDTH,
} from '../MessageAttachment/fileChipGrid';

export interface SizedAttachment {
  mimetype?: string | null | undefined;
  width?: number | null | undefined;
  height?: number | null | undefined;
}

const GROUP_GAP = 8;
const IMAGE_TILE_GAP = 8;
const AUDIO_CARD_HEIGHT = 68;
const AUDIO_CARD_GAP = 8;
export const FILE_PILL_HEIGHT = 52;

const stacked = (heights: number[], gap: number): number =>
  heights.length === 0
    ? 0
    : heights.reduce((sum, height) => sum + height, 0) + gap * (heights.length - 1);

function wrapRows<T>(
  items: T[],
  widthOf: (item: T) => number,
  available: number,
  gap: number,
): T[][] {
  const rows: T[][] = [];
  let row: T[] = [];
  let used = 0;
  for (const item of items) {
    const width = widthOf(item);
    const next = row.length === 0 ? width : used + gap + width;
    if (row.length > 0 && next > available) {
      rows.push(row);
      row = [item];
      used = width;
    } else {
      row.push(item);
      used = next;
    }
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

function imagesHeight(images: SizedAttachment[], available: number): number {
  if (images.length === 0) return 0;
  if (images.length === 1) {
    const tile = getImageTileSize(images[0]?.width, images[0]?.height, false);
    return tile.width > available
      ? Math.round((tile.height * available) / tile.width)
      : tile.height;
  }
  const widths = images.map(image => getImageTileSize(image.width, image.height, true).width);
  const rows = wrapRows(widths, width => Math.min(width, available), available, IMAGE_TILE_GAP);
  return stacked(
    rows.map(() => GROUP_TILE_HEIGHT),
    IMAGE_TILE_GAP,
  );
}

function videosHeight(videos: SizedAttachment[], contentWidth: number): number {
  if (videos.length === 0) return 0;
  const layout = getVideoRowLayout(videos);
  const available = Math.min(contentWidth, layout.maxWidth);
  const rows = wrapRows(
    layout.items,
    item => Math.min(item.minWidth, available),
    available,
    VIDEO_ROW_GAP,
  );
  return stacked(
    rows.map(row => {
      const ratios = row.reduce((sum, item) => sum + item.ratio, 0);
      const free = available - VIDEO_ROW_GAP * (row.length - 1);
      return Math.round(Math.min(VIDEO_ROW_MAX_HEIGHT, free / ratios));
    }),
    VIDEO_ROW_GAP,
  );
}

export function fileGridHeight(count: number, contentWidth: number): number {
  if (count === 0) return 0;
  const width = Math.min(contentWidth, FILE_CHIP_GRID_MAX_WIDTH);
  const columns = Math.max(
    1,
    Math.floor((width + FILE_CHIP_GRID_GAP) / (FILE_CHIP_MIN_WIDTH + FILE_CHIP_GRID_GAP)),
  );
  const rows = Math.ceil(count / columns);
  return stacked(Array<number>(rows).fill(FILE_PILL_HEIGHT), FILE_CHIP_GRID_GAP);
}

export function desktopAttachmentsBodyHeight(
  attachments: SizedAttachment[],
  contentWidth: number,
): number {
  const of = (prefix: string): SizedAttachment[] =>
    attachments.filter(attachment => attachment.mimetype?.startsWith(prefix));
  const videos = of('video/');
  const images = of('image/');
  const audios = of('audio/');
  const files = attachments.length - videos.length - images.length - audios.length;
  const groups = [
    videosHeight(videos, contentWidth),
    imagesHeight(images, contentWidth),
    stacked(
      audios.map(() => AUDIO_CARD_HEIGHT),
      AUDIO_CARD_GAP,
    ),
    fileGridHeight(files, contentWidth),
  ].filter(height => height > 0);
  return stacked(groups, GROUP_GAP);
}
