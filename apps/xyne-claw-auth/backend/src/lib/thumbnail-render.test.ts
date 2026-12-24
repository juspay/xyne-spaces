import { describe, expect, it } from "vitest";
import PDFDocument from "pdfkit";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { canRenderThumbnail, renderThumbnail, THUMBNAIL_MAX_HEIGHT, THUMBNAIL_WIDTH } from "./thumbnail-render.js";

function pdf(size: [number, number]): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size });
    const parts: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => parts.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(parts)));
    doc.fontSize(24).text("Report", 40, 40);
    doc.end();
  });
}

async function png(width: number, height: number): Promise<Buffer> {
  const canvas = createCanvas(width, height);
  canvas.getContext("2d").fillRect(0, 0, width, height);
  return canvas.encode("png");
}

async function size(jpeg: Buffer | null): Promise<{ width: number; height: number; jpeg: boolean }> {
  expect(jpeg).not.toBeNull();
  const image = await loadImage(jpeg!);
  return { width: image.width, height: image.height, jpeg: jpeg![0] === 0xff && jpeg![1] === 0xd8 };
}

describe("canRenderThumbnail", () => {
  it.each(["application/pdf", "image/png", "IMAGE/JPEG", "image/gif", "image/webp"])("accepts %s", (type) => {
    expect(canRenderThumbnail(type)).toBe(true);
  });

  it.each(["image/svg+xml", "image/heic", "text/html", "application/zip", ""])("refuses %s", (type) => {
    expect(canRenderThumbnail(type)).toBe(false);
  });
});

describe("renderThumbnail", () => {
  it("draws page one of a pdf at thumbnail width", async () => {
    expect(await size(await renderThumbnail(await pdf([792, 612]), "application/pdf"))).toEqual({
      width: THUMBNAIL_WIDTH,
      height: Math.round((612 * THUMBNAIL_WIDTH) / 792),
      jpeg: true,
    });
  });

  it("keeps only the top of a very tall pdf page", async () => {
    const result = await size(await renderThumbnail(await pdf([200, 14_000]), "application/pdf"));
    expect(result.height).toBe(THUMBNAIL_MAX_HEIGHT);
  });

  it("keeps a very wide pdf page within the thumbnail width", async () => {
    const result = await size(await renderThumbnail(await pdf([14_000, 200]), "application/pdf"));
    expect(result.width).toBe(THUMBNAIL_WIDTH);
    expect(result.width * result.height).toBeLessThanOrEqual(THUMBNAIL_WIDTH * THUMBNAIL_MAX_HEIGHT);
  });

  it("keeps a tiny pdf page within the thumbnail width", async () => {
    const result = await size(await renderThumbnail(await pdf([10, 10]), "application/pdf"));
    expect(result.width).toBeLessThanOrEqual(THUMBNAIL_WIDTH);
    expect(result.height).toBeLessThanOrEqual(THUMBNAIL_MAX_HEIGHT);
  });

  it("rejects a broken pdf", async () => {
    await expect(renderThumbnail(Buffer.from("%PDF-1.7 broken"), "application/pdf")).rejects.toThrow();
  });

  it("shrinks a large image inside an 800 box", async () => {
    expect(await size(await renderThumbnail(await png(2000, 1000), "image/png"))).toEqual({ width: 800, height: 400, jpeg: true });
  });

  it("never enlarges a small image", async () => {
    expect(await size(await renderThumbnail(await png(50, 20), "image/png"))).toEqual({ width: 50, height: 20, jpeg: true });
  });

  it("skips images whose header claims too many pixels", async () => {
    const header = Buffer.alloc(64);
    header.writeUInt32BE(0x89504e47, 0);
    header.write("IHDR", 12, "ascii");
    header.writeUInt32BE(40_000, 16);
    header.writeUInt32BE(40_000, 20);
    expect(await renderThumbnail(header, "image/png")).toBeNull();
  });

  it("skips bytes that are not the image they claim to be", async () => {
    expect(await renderThumbnail(Buffer.from("<svg></svg>"), "image/png")).toBeNull();
  });

  it("skips unsupported types", async () => {
    expect(await renderThumbnail(Buffer.from("<svg></svg>"), "image/svg+xml")).toBeNull();
  });
});
