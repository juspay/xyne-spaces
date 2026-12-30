import { crc32, deflateSync } from "node:zlib";
import PDFDocument from "pdfkit";
import jpeg from "jpeg-js";
import { GifWriter } from "omggif";
import { PNG } from "pngjs";

export const WEBP_2X1 = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAQAAAA8Q87//8x8OMqL/AQA=", "base64");

export function pdf(size: [number, number], userPassword?: string): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size, margin: 0, ...(userPassword ? { userPassword } : {}) });
    const parts: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => parts.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(parts)));
    doc.rect(0, 0, size[0], Math.min(size[1], 40)).fill("#0000ff");
    doc.end();
  });
}

export function png(width: number, height: number, rgba: [number, number, number, number] = [255, 0, 0, 255], bitDepth: 8 | 16 = 8): Buffer {
  if (bitDepth === 16) {
    const data = new Uint16Array(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set(rgba.map((v) => v * 257), i * 4);
    return PNG.sync.write({ width, height, data } as unknown as PNG, { bitDepth: 16, inputHasAlpha: true, colorType: 6 });
  }
  const image = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) image.data.set(rgba, i * 4);
  return PNG.sync.write(image);
}

export function jpg(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 4, 0);
  for (let i = 0; i < width * height; i++) data.set([0, 255, 0, 255], i * 4);
  return jpeg.encode({ width, height, data }, 90).data;
}

export function gif(width: number, height: number): Buffer {
  const out = Buffer.alloc(1024 + width * height * 2);
  const writer = new GifWriter(out, width, height, { palette: [0x0000ff, 0xffffff] });
  writer.addFrame(0, 0, width, height, new Array<number>(width * height).fill(0));
  return out.subarray(0, writer.end());
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function interlacedPng(width: number, height: number, raw: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[12] = 1;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function gifWithWideFrame(): Buffer {
  const out = Buffer.alloc(4096);
  const writer = new GifWriter(out, 4, 4, { palette: [0x0000ff, 0xffffff] });
  writer.addFrame(0, 0, 40, 4, new Array<number>(160).fill(0));
  return out.subarray(0, writer.end());
}

export function pngHeader(width: number, height: number, bitDepth = 8): Buffer {
  const header = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  header[24] = bitDepth;
  header[25] = 6;
  return header;
}

export function decoded(thumbnail: Buffer | null): { width: number; height: number; pixel: (x: number, y: number) => number[] } {
  if (!thumbnail) throw new Error("no thumbnail");
  if (thumbnail[0] !== 0xff || thumbnail[1] !== 0xd8) throw new Error("not a jpeg");
  const image = jpeg.decode(thumbnail, { useTArray: true });
  return {
    width: image.width,
    height: image.height,
    pixel: (x, y) => Array.from(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)),
  };
}
