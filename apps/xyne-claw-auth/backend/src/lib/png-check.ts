import { promisify } from "node:util";
import { inflate } from "node:zlib";

const inflateAsync = promisify(inflate);
/** pdfkit can't read a longer text chunk. */
const MAX_TEXT_BYTES = 64 * 1024;
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Whether the PDF gallery takes these PNG bytes. pdfkit decodes images with transparency
 * itself, so those are decoded here first, up to `room.bytes` for the whole gallery;
 * opaque ones are copied as they are.
 */
export async function isDrawablePng(png: Buffer, room: { bytes: number }): Promise<boolean> {
  if (png.length < 33 || png.toString("latin1", 0, 4) !== "\x89PNG" || png.readUInt32BE(8) !== 13 || png.toString("latin1", 12, 16) !== "IHDR") return false;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const bits = png[24]!;
  const colorType = png[25]!;
  const interlaced = png[28] !== 0;
  const channels = CHANNELS[colorType];
  if (!channels || !width || !height) return false;

  const data: Buffer[] = [];
  let indexedAlpha = false;
  let ended = false;
  for (let pos = 8; pos + 12 <= png.length && !ended; ) {
    const size = png.readUInt32BE(pos);
    const type = png.toString("latin1", pos + 4, pos + 8);
    if (pos + 12 + size > png.length || (type === "IHDR" && pos !== 8)) return false;
    // pdfkit reads these two in its own way outside indexed images.
    if ((type === "tRNS" || type === "PLTE") && colorType !== 3) return false;
    if (type === "tEXt" && size > MAX_TEXT_BYTES) return false;
    if (type === "IDAT") data.push(png.subarray(pos + 8, pos + 8 + size));
    if (type === "tRNS") indexedAlpha = true;
    ended = type === "IEND";
    pos += 12 + size;
  }
  if (!ended || interlaced) return false;
  if (colorType < 4 && !indexedAlpha) return true; // Copied into the PDF as it is, never decoded.
  if (bits !== 8 && !(bits === 16 && colorType >= 4)) return false;

  const row = 1 + (width * channels * bits) / 8;
  if (row * height > room.bytes) return false;
  const pixels = await inflateAsync(Buffer.concat(data), { maxOutputLength: row * height }).catch(() => null);
  if (pixels?.length !== row * height) return false;
  for (let at = 0; at < pixels.length; at += row) if (pixels[at]! > 4) return false;
  room.bytes -= pixels.length;
  return true;
}
