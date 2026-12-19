import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { imageDimensions } from "./image-dimensions.js";

async function encoded(format: "png" | "jpeg" | "webp", width: number, height: number): Promise<Buffer> {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#336699";
  context.fillRect(0, 0, width, height);
  if (format === "png") return canvas.encode("png");
  return canvas.encode(format, 80);
}

function gif(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(13);
  bytes.write("GIF89a", 0, "ascii");
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  return bytes;
}

describe("imageDimensions", () => {
  it.each(["png", "jpeg", "webp"] as const)("reads %s size from the header", async (format) => {
    expect(imageDimensions(await encoded(format, 321, 123))).toEqual({ width: 321, height: 123 });
  });

  it("reads gif size from the header", () => {
    expect(imageDimensions(gif(40, 30))).toEqual({ width: 40, height: 30 });
  });

  it("reads a huge declared png size without decoding it", () => {
    const header = Buffer.alloc(24);
    header.writeUInt32BE(0x89504e47, 0);
    header.write("IHDR", 12, "ascii");
    header.writeUInt32BE(50_000, 16);
    header.writeUInt32BE(50_000, 20);
    expect(imageDimensions(header)).toEqual({ width: 50_000, height: 50_000 });
  });

  it.each([
    ["empty", Buffer.alloc(0)],
    ["text", Buffer.from("hello world, not an image at all")],
    ["cut jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])],
    ["zero size gif", gif(0, 10)],
  ])("returns null for %s", (_name, bytes) => {
    expect(imageDimensions(bytes)).toBeNull();
  });
});
