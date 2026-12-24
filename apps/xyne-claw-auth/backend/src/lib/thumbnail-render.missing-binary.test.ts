import { describe, expect, it, vi } from "vitest";

vi.mock("@napi-rs/canvas", () => {
  throw new Error("Cannot find native binding for this platform");
});

describe("renderThumbnail without the canvas binary", () => {
  it("rejects instead of crashing, so the queue only logs and the card keeps its icon", async () => {
    const { renderThumbnail } = await import("./thumbnail-render.js");
    await expect(renderThumbnail(Buffer.from("%PDF-1.7"), "application/pdf")).rejects.toThrow();
    const png = Buffer.alloc(32);
    png.writeUInt32BE(0x89504e47, 0);
    png.writeUInt32BE(0x0d0a1a0a, 4);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(10, 16);
    png.writeUInt32BE(10, 20);
    await expect(renderThumbnail(png, "image/png")).rejects.toThrow();
  });
});
