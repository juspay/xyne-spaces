import { createRequire } from "node:module";
import path from "node:path";
import { imageDimensions } from "./image-dimensions.js";

export const THUMBNAIL_WIDTH = 640;
export const THUMBNAIL_MAX_HEIGHT = 800;
export const MAX_SOURCE_PIXELS = 64_000_000;
export const MAX_CANVAS_PIXELS = THUMBNAIL_WIDTH * THUMBNAIL_MAX_HEIGHT;

const IMAGE_BOX = 800;
const JPEG_QUALITY = 80;
const PDF_TYPE = "application/pdf";
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function canRenderThumbnail(mimeType: string): boolean {
  const type = mimeType.toLowerCase();
  return type === PDF_TYPE || IMAGE_TYPES.has(type);
}

function pdfjsAssets(): { standardFontDataUrl: string; cMapUrl: string; wasmUrl: string; iccUrl: string } {
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const dir = (name: string): string => `${path.join(root, name)}${path.sep}`;
  return { standardFontDataUrl: dir("standard_fonts"), cMapUrl: dir("cmaps"), wasmUrl: dir("wasm"), iccUrl: dir("iccs") };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

async function renderPdf(bytes: Uint8Array): Promise<Buffer | null> {
  const [{ getDocument }, { createCanvas }] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("@napi-rs/canvas"),
  ]);
  const task = getDocument({
    data: Buffer.isBuffer(bytes) ? new Uint8Array(bytes) : bytes,
    ...pdfjsAssets(),
    verbosity: 0,
    enableXfa: false,
    maxImageSize: MAX_SOURCE_PIXELS,
    isOffscreenCanvasSupported: false,
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const pageWidth = page.getViewport({ scale: 1 }).width;
    if (!Number.isFinite(pageWidth) || pageWidth <= 0) return null;
    const scale = Math.min(THUMBNAIL_WIDTH / pageWidth, 8);
    const viewport = page.getViewport({ scale });
    const width = clamp(Math.round(viewport.width), 1, THUMBNAIL_WIDTH);
    const height = clamp(Math.round(viewport.height), 1, THUMBNAIL_MAX_HEIGHT);
    if (width * height > MAX_CANVAS_PIXELS) return null;
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    return await canvas.encode("jpeg", JPEG_QUALITY);
  } finally {
    await task.destroy();
  }
}

async function renderImage(bytes: Uint8Array): Promise<Buffer | null> {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = imageDimensions(source);
  if (!size || size.width * size.height > MAX_SOURCE_PIXELS) return null;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const image = await loadImage(source);
  if (image.width * image.height > MAX_SOURCE_PIXELS) return null;
  const ratio = Math.min(1, IMAGE_BOX / image.width, IMAGE_BOX / image.height);
  const width = Math.max(1, Math.round(image.width * ratio));
  const height = Math.max(1, Math.round(image.height * ratio));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas.encode("jpeg", JPEG_QUALITY);
}

export async function renderThumbnail(bytes: Uint8Array, mimeType: string): Promise<Buffer | null> {
  const type = mimeType.toLowerCase();
  if (type === PDF_TYPE) return renderPdf(bytes);
  if (IMAGE_TYPES.has(type)) return renderImage(bytes);
  return null;
}
