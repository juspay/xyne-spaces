import { describe, expect, it } from "vitest";
import { imageHeader } from "./image-header.js";
import { WEBP_2X1, gif, jpg, png, pngHeader } from "./thumbnail.fixture.js";

describe("imageHeader", () => {
  it("reads the format and size of each kind from its header", () => {
    expect(imageHeader(png(321, 123))).toEqual({ format: "png", width: 321, height: 123, bytesPerPixel: 4 });
    expect(imageHeader(jpg(321, 123))).toEqual({ format: "jpeg", width: 321, height: 123, bytesPerPixel: 4 });
    expect(imageHeader(gif(40, 30))).toEqual({ format: "gif", width: 40, height: 30, bytesPerPixel: 4 });
    expect(imageHeader(WEBP_2X1)).toEqual({ format: "webp", width: 2, height: 1, bytesPerPixel: 4 });
  });

  it("counts eight bytes a pixel for a 16-bit png", () => {
    expect(imageHeader(png(4, 4, [1, 2, 3, 255], 16))?.bytesPerPixel).toBe(8);
  });

  it("reads a huge declared size without decoding anything", () => {
    expect(imageHeader(pngHeader(50_000, 50_000))).toEqual({ format: "png", width: 50_000, height: 50_000, bytesPerPixel: 4 });
  });

  it.each([
    ["empty", Buffer.alloc(0)],
    ["text", Buffer.from("hello world, not an image at all")],
    ["svg", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")],
    ["cut jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])],
    ["zero size gif", gif(1, 1).fill(0, 6, 8)],
    ["zero size png", pngHeader(0, 10)],
  ])("finds nothing in %s", (_name, bytes) => {
    expect(imageHeader(bytes)).toBeNull();
  });
});
