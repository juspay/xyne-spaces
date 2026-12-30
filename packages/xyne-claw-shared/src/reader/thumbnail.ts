import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { imageHeader, type ImageHeader } from "./image-header.js";
import { isImageType, isPdfType } from "./thumbnail-types.js";

export const THUMBNAIL_WIDTH = 640;
export const THUMBNAIL_MAX_HEIGHT = 800;
export const IMAGE_BOX = 800;
export const MAX_SOURCE_SIDE = 16_384;
export const MAX_SOURCE_PIXELS = 32_000_000;
export const MAX_DECODED_BYTES = 192 * 1024 * 1024;

const MAX_PDF_SCALE = 8;
const MAX_PDF_RENDER_HEIGHT = 2 ** 30;
const JPEG_QUALITY = 80;
const FPDF_ANNOT = 0x01;
const FPDF_REVERSE_BYTE_ORDER = 0x10;
const WHITE = 0xffffffff;
const FPDF_ERR_PASSWORD = 4;
const PNG_INTERLACE_BYTE = 28;

export interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
}

function wasmFile(name: string, specifier: string): ArrayBuffer {
  const bundled = fileURLToPath(new URL(`./${name}`, import.meta.url));
  return new Uint8Array(readFileSync(existsSync(bundled) ? bundled : createRequire(import.meta.url).resolve(specifier))).buffer;
}

export function withinSourceLimits(header: Pick<ImageHeader, "width" | "height" | "bytesPerPixel">): boolean {
  const { width, height, bytesPerPixel } = header;
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= MAX_SOURCE_SIDE &&
    height <= MAX_SOURCE_SIDE &&
    width * height <= MAX_SOURCE_PIXELS &&
    width * height * bytesPerPixel <= MAX_DECODED_BYTES
  );
}

export function pdfFrame(pageWidth: number, pageHeight: number): { width: number; height: number; pageHeight: number } | null {
  if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) return null;
  const scale = Math.min(THUMBNAIL_WIDTH / pageWidth, MAX_PDF_SCALE);
  const width = Math.min(THUMBNAIL_WIDTH, Math.max(1, Math.round(pageWidth * scale)));
  const fullHeight = Math.max(1, Math.round(pageHeight * scale));
  if (fullHeight > MAX_PDF_RENDER_HEIGHT) return null;
  return { width, height: Math.min(THUMBNAIL_MAX_HEIGHT, fullHeight), pageHeight: fullHeight };
}

async function renderPdf(bytes: Buffer): Promise<Raster | null> {
  const { init } = await import("@embedpdf/pdfium");
  const lib = await init({ wasmBinary: wasmFile("pdfium.wasm", "@embedpdf/pdfium/pdfium.wasm") });
  const wasm = lib.pdfium;
  lib.PDFiumExt_Init();
  const source = wasm.wasmExports.malloc(bytes.length);
  if (!source) return null;
  wasm.HEAPU8.set(bytes, source);
  const doc = lib.FPDF_LoadMemDocument(source, bytes.length, "");
  if (!doc) {
    const error = lib.FPDF_GetLastError();
    if (error === FPDF_ERR_PASSWORD) return null;
    throw new Error(`the pdf could not be opened (error ${error})`);
  }
  const page = lib.FPDF_LoadPage(doc, 0);
  if (!page) return null;
  const frame = pdfFrame(lib.FPDF_GetPageWidthF(page), lib.FPDF_GetPageHeightF(page));
  if (!frame) return null;
  const bitmap = lib.FPDFBitmap_Create(frame.width, frame.height, 0);
  if (!bitmap) return null;
  lib.FPDFBitmap_FillRect(bitmap, 0, 0, frame.width, frame.height, WHITE);
  lib.FPDF_RenderPageBitmap(bitmap, page, 0, 0, frame.width, frame.pageHeight, 0, FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
  const stride = lib.FPDFBitmap_GetStride(bitmap);
  const start = lib.FPDFBitmap_GetBuffer(bitmap);
  const row = frame.width * 4;
  if (stride < row || !start) return null;
  const data = new Uint8Array(row * frame.height);
  for (let y = 0; y < frame.height; y++) data.set(wasm.HEAPU8.subarray(start + y * stride, start + y * stride + row), y * row);
  return { width: frame.width, height: frame.height, data };
}

export function pngInflatesWithin(bytes: Buffer, limit: number): boolean {
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "IEND") break;
    if (type === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  try {
    inflateSync(Buffer.concat(parts), { maxOutputLength: Math.max(1, limit) });
    return true;
  } catch {
    return false;
  }
}

async function decodeImage(bytes: Buffer, header: ImageHeader): Promise<Raster | null> {
  switch (header.format) {
    case "png": {
      const raw = header.width * header.height * header.bytesPerPixel + 2 * header.height + 64;
      if (bytes[PNG_INTERLACE_BYTE] === 1 && !pngInflatesWithin(bytes, raw)) return null;
      const { PNG } = await import("pngjs");
      const image = PNG.sync.read(bytes);
      return { width: image.width, height: image.height, data: image.data };
    }
    case "jpeg": {
      const { default: jpeg } = await import("jpeg-js");
      const image = jpeg.decode(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        tolerantDecoding: true,
        maxResolutionInMP: MAX_SOURCE_PIXELS / 1_000_000,
        maxMemoryUsageInMB: MAX_DECODED_BYTES / (1024 * 1024),
      });
      return { width: image.width, height: image.height, data: image.data };
    }
    case "gif": {
      const { GifReader } = await import("omggif");
      const reader = new GifReader(bytes);
      if (reader.numFrames() === 0) return null;
      const frame = reader.frameInfo(0);
      if (frame.x + frame.width > reader.width || frame.y + frame.height > reader.height) return null;
      const data = new Uint8Array(reader.width * reader.height * 4);
      reader.decodeAndBlitFrameRGBA(0, data);
      return { width: reader.width, height: reader.height, data };
    }
    case "webp": {
      const { default: decode, init } = await import("@jsquash/webp/decode.js");
      const options = { noInitialRun: true, wasmBinary: wasmFile("webp_dec.wasm", "@jsquash/webp/codec/dec/webp_dec.wasm") };
      await init(options);
      const image = await decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      return { width: image.width, height: image.height, data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength) };
    }
  }
}

export function shrinkOntoWhite(source: Raster, box: number): Raster {
  const ratio = Math.min(1, box / source.width, box / source.height);
  const width = Math.max(1, Math.round(source.width * ratio));
  const height = Math.max(1, Math.round(source.height * ratio));
  const sums = new Float64Array(width * height * 3);
  const counts = new Uint32Array(width * height);
  const columns = new Uint32Array(source.width);
  for (let x = 0; x < source.width; x++) columns[x] = Math.min(width - 1, Math.floor((x * width) / source.width));
  for (let y = 0; y < source.height; y++) {
    const target = Math.min(height - 1, Math.floor((y * height) / source.height)) * width;
    let at = y * source.width * 4;
    for (let x = 0; x < source.width; x++, at += 4) {
      const cell = target + columns[x]!;
      const alpha = source.data[at + 3]!;
      const white = 255 * (255 - alpha);
      sums[cell * 3] = sums[cell * 3]! + (source.data[at]! * alpha + white) / 255;
      sums[cell * 3 + 1] = sums[cell * 3 + 1]! + (source.data[at + 1]! * alpha + white) / 255;
      sums[cell * 3 + 2] = sums[cell * 3 + 2]! + (source.data[at + 2]! * alpha + white) / 255;
      counts[cell] = counts[cell]! + 1;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let cell = 0; cell < width * height; cell++) {
    const n = counts[cell] || 1;
    data[cell * 4] = Math.round(sums[cell * 3]! / n);
    data[cell * 4 + 1] = Math.round(sums[cell * 3 + 1]! / n);
    data[cell * 4 + 2] = Math.round(sums[cell * 3 + 2]! / n);
    data[cell * 4 + 3] = 255;
  }
  return { width, height, data };
}

async function encodeJpeg(raster: Raster): Promise<Buffer> {
  const { default: jpeg } = await import("jpeg-js");
  return jpeg.encode({ width: raster.width, height: raster.height, data: Buffer.from(raster.data.buffer, raster.data.byteOffset, raster.data.byteLength) }, JPEG_QUALITY).data;
}

async function renderImage(bytes: Buffer): Promise<Raster | null> {
  const header = imageHeader(bytes);
  if (!header || !withinSourceLimits(header)) return null;
  const decoded = await decodeImage(bytes, header);
  if (!decoded || !withinSourceLimits({ ...decoded, bytesPerPixel: 4 }) || decoded.data.length < decoded.width * decoded.height * 4) return null;
  return shrinkOntoWhite(decoded, IMAGE_BOX);
}

export async function renderThumbnail(bytes: Buffer, mimeType: string): Promise<Buffer | null> {
  const raster = isPdfType(mimeType) ? await renderPdf(bytes) : isImageType(mimeType) ? await renderImage(bytes) : null;
  return raster ? encodeJpeg(raster) : null;
}
