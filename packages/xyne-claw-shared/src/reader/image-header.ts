export type ImageFormat = "png" | "jpeg" | "gif" | "webp";

export interface ImageHeader {
  format: ImageFormat;
  width: number;
  height: number;
  bytesPerPixel: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_STANDALONE = new Set([0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8]);
const JPEG_NOT_FRAME = new Set([0xc4, 0xc8, 0xcc]);

function png(bytes: Buffer): ImageHeader | null {
  if (bytes.length < 29 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b) || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { format: "png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytesPerPixel: bytes[24] === 16 ? 8 : 4 };
}

function gif(bytes: Buffer): ImageHeader | null {
  const magic = bytes.toString("latin1", 0, 6);
  if (bytes.length < 10 || (magic !== "GIF87a" && magic !== "GIF89a")) return null;
  return { format: "gif", width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8), bytesPerPixel: 4 };
}

function webp(bytes: Buffer): ImageHeader | null {
  if (bytes.length < 30 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return null;
  const chunk = bytes.toString("latin1", 12, 16);
  const found = (width: number, height: number): ImageHeader => ({ format: "webp", width, height, bytesPerPixel: 4 });
  if (chunk === "VP8X") return found(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3));
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return found((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8 ") return found(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  return null;
}

function jpeg(bytes: Buffer): ImageHeader | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && !JPEG_NOT_FRAME.has(marker)) {
      return { format: "jpeg", width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5), bytesPerPixel: 4 };
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    offset += JPEG_STANDALONE.has(marker) ? 2 : 2 + bytes.readUInt16BE(offset + 2);
  }
  return null;
}

export function imageHeader(bytes: Buffer): ImageHeader | null {
  const found = png(bytes) ?? jpeg(bytes) ?? gif(bytes) ?? webp(bytes);
  if (!found || found.width <= 0 || found.height <= 0) return null;
  return found;
}
