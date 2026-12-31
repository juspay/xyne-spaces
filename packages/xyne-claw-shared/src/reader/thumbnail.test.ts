import { describe, expect, it } from "vitest";
import { canRenderThumbnail } from "./thumbnail-types.js";
import {
  IMAGE_BOX,
  MAX_DECODED_BYTES,
  MAX_SOURCE_PIXELS,
  MAX_SOURCE_SIDE,
  THUMBNAIL_MAX_HEIGHT,
  THUMBNAIL_WIDTH,
  pdfFrame,
  pngInflatesWithin,
  renderThumbnail,
  shrinkOntoWhite,
  withinSourceLimits,
} from "./thumbnail.js";
import { WEBP_2X1, decoded, gif, gifWithWideFrame, interlacedPng, jpg, pdf, png, pngHeader } from "./thumbnail.fixture.js";

const near = (actual: number[], expected: number[]) => actual.forEach((v, i) => expect(Math.abs(v - expected[i]!)).toBeLessThanOrEqual(12));

describe("canRenderThumbnail", () => {
  it.each(["application/pdf", "image/png", "IMAGE/JPEG", "image/jpg", "image/gif", "image/webp", "application/pdf; charset=binary"])("takes %s", (type) => {
    expect(canRenderThumbnail(type)).toBe(true);
  });

  it.each(["image/svg+xml", "image/heic", "image/tiff", "text/html", "application/zip", ""])("refuses %s", (type) => {
    expect(canRenderThumbnail(type)).toBe(false);
  });
});

describe("source limits", () => {
  const ok = { width: 4000, height: 3000, bytesPerPixel: 4 };

  it("takes an ordinary photo", () => {
    expect(withinSourceLimits(ok)).toBe(true);
  });

  it.each([
    ["a width past the side limit", { ...ok, width: MAX_SOURCE_SIDE + 1, height: 10 }],
    ["a height past the side limit", { ...ok, width: 10, height: MAX_SOURCE_SIDE + 1 }],
    ["too many pixels within both sides", { ...ok, width: 8000, height: Math.ceil(MAX_SOURCE_PIXELS / 8000) + 1 }],
    ["a decoded size past the limit within the pixel limit", { width: 5100, height: 5100, bytesPerPixel: 8 }],
    ["no width", { ...ok, width: 0 }],
    ["a fractional size", { ...ok, height: 1.5 }],
  ])("refuses %s", (_name, header) => {
    expect(withinSourceLimits(header)).toBe(false);
  });

  it("keeps the decoded limit above what the pixel limit allows at 8 bits", () => {
    expect(MAX_SOURCE_PIXELS * 4).toBeLessThanOrEqual(MAX_DECODED_BYTES);
  });
});

describe("pdfFrame", () => {
  it("draws a page at thumbnail width", () => {
    expect(pdfFrame(792, 612)).toEqual({ width: THUMBNAIL_WIDTH, height: 495, pageHeight: 495 });
  });

  it("keeps the top of a very tall page", () => {
    expect(pdfFrame(200, 14_000)).toEqual({ width: THUMBNAIL_WIDTH, height: THUMBNAIL_MAX_HEIGHT, pageHeight: 44_800 });
  });

  it("keeps a very wide page one pixel high at least", () => {
    expect(pdfFrame(14_000, 1)).toEqual({ width: THUMBNAIL_WIDTH, height: 1, pageHeight: 1 });
  });

  it("enlarges a tiny page at most eight times", () => {
    expect(pdfFrame(10, 10)).toEqual({ width: 80, height: 80, pageHeight: 80 });
  });

  it.each([
    [0, 100],
    [100, -1],
    [Number.NaN, 100],
    [100, Number.POSITIVE_INFINITY],
  ])("refuses a page of %s by %s", (width, height) => {
    expect(pdfFrame(width, height)).toBeNull();
  });
});

describe("shrinkOntoWhite", () => {
  it("averages and puts transparent pixels on white", () => {
    const data = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0]);
    const out = shrinkOntoWhite({ width: 2, height: 1, data }, 1);
    expect(out.width).toBe(1);
    expect(Array.from(out.data)).toEqual([128, 128, 128, 255]);
  });
});

describe("renderThumbnail", () => {
  it("draws page one of a pdf at thumbnail width", async () => {
    const image = decoded(await renderThumbnail(await pdf([792, 612]), "application/pdf"));
    expect({ width: image.width, height: image.height }).toEqual({ width: THUMBNAIL_WIDTH, height: 495 });
    near(image.pixel(10, 5), [0, 0, 255]);
    near(image.pixel(10, 400), [255, 255, 255]);
  });

  it("keeps only the top of a very tall pdf page", async () => {
    const image = decoded(await renderThumbnail(await pdf([200, 14_000]), "application/pdf"));
    expect({ width: image.width, height: image.height }).toEqual({ width: THUMBNAIL_WIDTH, height: THUMBNAIL_MAX_HEIGHT });
    near(image.pixel(10, 5), [0, 0, 255]);
  });

  it("makes none for a pdf that needs a password", async () => {
    expect(await renderThumbnail(await pdf([200, 100], "secret"), "application/pdf")).toBeNull();
  });

  it("rejects a pdf it can't open", async () => {
    await expect(renderThumbnail(Buffer.from("%PDF-1.7 broken"), "application/pdf")).rejects.toThrow(/could not be opened/);
  });

  it("shrinks a large image inside the box", async () => {
    const image = decoded(await renderThumbnail(png(2000, 1000), "image/png"));
    expect({ width: image.width, height: image.height }).toEqual({ width: IMAGE_BOX, height: 400 });
    near(image.pixel(400, 200), [255, 0, 0]);
  });

  it("never enlarges a small image", async () => {
    const image = decoded(await renderThumbnail(png(50, 20), "image/png"));
    expect({ width: image.width, height: image.height }).toEqual({ width: 50, height: 20 });
  });

  it("puts a transparent image on white", async () => {
    near(decoded(await renderThumbnail(png(20, 20, [0, 0, 0, 0]), "image/png")).pixel(10, 10), [255, 255, 255]);
  });

  it("reads a 16-bit png", async () => {
    near(decoded(await renderThumbnail(png(30, 30, [0, 0, 255, 255], 16), "image/png")).pixel(5, 5), [0, 0, 255]);
  });

  it("draws a jpeg, the first frame of a gif and a webp", async () => {
    near(decoded(await renderThumbnail(jpg(64, 48), "image/jpeg")).pixel(32, 24), [0, 255, 0]);
    near(decoded(await renderThumbnail(gif(30, 10), "image/gif")).pixel(15, 5), [0, 0, 255]);
    const webp = decoded(await renderThumbnail(WEBP_2X1, "image/webp"));
    expect({ width: webp.width, height: webp.height }).toEqual({ width: 2, height: 1 });
  });

  it("goes by the bytes, not the type it was given", async () => {
    near(decoded(await renderThumbnail(jpg(16, 16), "image/png")).pixel(8, 8), [0, 255, 0]);
  });

  it("decodes nothing when the header claims too many pixels", async () => {
    expect(await renderThumbnail(pngHeader(40_000, 40_000), "image/png")).toBeNull();
    expect(await renderThumbnail(pngHeader(MAX_SOURCE_SIDE + 1, 1), "image/png")).toBeNull();
    expect(await renderThumbnail(pngHeader(5100, 5100, 16), "image/png")).toBeNull();
  });

  it("draws an interlaced png", async () => {
    near(decoded(await renderThumbnail(interlacedPng(1, 1, Buffer.from([0, 0, 0, 255, 255])), "image/png")).pixel(0, 0), [0, 0, 255]);
  });

  it("decodes nothing when an interlaced png inflates past its size", async () => {
    const bomb = interlacedPng(10, 10, Buffer.alloc(20 * 1024 * 1024));
    expect(pngInflatesWithin(bomb, 10 * 10 * 4 + 2 * 10 + 64)).toBe(false);
    expect(await renderThumbnail(bomb, "image/png")).toBeNull();
  });

  it("decodes nothing when a gif frame is larger than the image it claims", async () => {
    expect(await renderThumbnail(gifWithWideFrame(), "image/gif")).toBeNull();
  });

  it("finds nothing in bytes that are no image", async () => {
    expect(await renderThumbnail(Buffer.from("<svg></svg>"), "image/png")).toBeNull();
  });

  it("makes none for other types", async () => {
    expect(await renderThumbnail(png(10, 10), "image/svg+xml")).toBeNull();
    expect(await renderThumbnail(Buffer.from("hello"), "text/plain")).toBeNull();
  });
});
