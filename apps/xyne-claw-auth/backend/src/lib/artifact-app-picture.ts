import { randomUUID } from "node:crypto";

export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
export const MAX_PICTURE_SIDE = 4096;
export const MIN_PICTURE_SIDE = 16;
export const PICTURE_MIME_TYPES = ["image/png", "image/jpeg"] as const;

export type PictureMimeType = (typeof PICTURE_MIME_TYPES)[number];

export interface PictureInfo {
  mimeType: PictureMimeType;
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_STANDALONE_MARKERS = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7]);

function pngInfo(bytes: Buffer): PictureInfo | null {
  if (bytes.length < 24 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return null;
  if (bytes.toString("ascii", 12, 16) !== "IHDR") return null;
  return { mimeType: "image/png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegInfo(bytes: Buffer): PictureInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (JPEG_STANDALONE_MARKERS.has(marker)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (JPEG_FRAME_MARKERS.has(marker)) {
      if (offset + 9 > bytes.length) return null;
      return { mimeType: "image/jpeg", height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

export function readPicture(bytes: Buffer): PictureInfo | null {
  if (bytes.length === 0 || bytes.length > MAX_PICTURE_BYTES) return null;
  const info = pngInfo(bytes) ?? jpegInfo(bytes);
  if (!info) return null;
  const sides = [info.width, info.height];
  if (sides.some((side) => side < MIN_PICTURE_SIDE || side > MAX_PICTURE_SIDE)) return null;
  return info;
}

export function picturePathFor(appId: string, versionId: string, mimeType: PictureMimeType): string {
  const extension = mimeType === "image/png" ? "png" : "jpg";
  return `artifact-apps/${appId}/pictures/${versionId}-${randomUUID()}.${extension}`;
}

export function pictureMimeTypeOf(path: string): PictureMimeType {
  return path.endsWith(".png") ? "image/png" : "image/jpeg";
}
