import { crc32, deflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { isDrawablePng } from "./png-check.js";
import { renderAttachmentsToPdf } from "./result-pdf.js";

const chunk = (type: string, data: Buffer, size = data.length) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(size >>> 0, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 4 + body.length);
  return out;
};
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function png(o: { colorType?: number; interlace?: number; width?: number; height?: number; data?: Buffer; extra?: Buffer[] } = {}) {
  const { colorType = 6, interlace = 0, width = 2, height = 2 } = o;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colorType, 0, 0, interlace], 8);
  const channels = { 2: 3, 3: 1, 6: 4 }[colorType]!;
  const data = o.data ?? deflateSync(Buffer.alloc(2 * (1 + 2 * channels)));
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), ...(o.extra ?? []), chunk("IDAT", data), chunk("IEND", Buffer.alloc(0))]);
}

it("accepts images the PDF can show, and the PDF shows them", async () => {
  const uncaught = vi.fn();
  process.on("uncaughtException", uncaught);
  onTestFinished(() => { process.off("uncaughtException", uncaught); });
  const palette = [chunk("PLTE", Buffer.alloc(6)), chunk("tRNS", Buffer.from([0, 255]))];
  for (const image of [png(), png({ colorType: 2 }), png({ colorType: 3, extra: palette })]) {
    expect(await isDrawablePng(image, { bytes: 100 })).toBe(true);
    const pdf = await renderAttachmentsToPdf([{ data: image.toString("base64"), mimeType: "image/png", fileName: "a.png" }]);
    expect(pdf.toString("latin1")).toContain("/Subtype /Image");
  }
  expect(uncaught).not.toHaveBeenCalled();
});

it("turns down images it can't decode completely", async () => {
  const rows = Buffer.alloc(18);
  rows[9] = 9; // An unknown row filter.
  const bad = {
    damaged: png({ data: Buffer.from("not deflate") }),
    filter: png({ data: deflateSync(rows) }),
    short: png({ data: deflateSync(Buffer.alloc(4)) }),
    larger: png({ data: deflateSync(Buffer.alloc(1_000_000)) }),
    interlaced: png({ interlace: 1 }),
    huge: png({ width: 60_000, height: 60_000 }),
    chunkSize: png({ extra: [chunk("aaAa", Buffer.alloc(0), -12)] }),
    headerSize: Buffer.concat([SIGNATURE, chunk("IHDR", Buffer.concat([png().subarray(16, 29), Buffer.alloc(12)])), png().subarray(33)]),
    transparency: png({ extra: [chunk("tRNS", Buffer.alloc(6))] }),
    palette: png({ colorType: 2, extra: [chunk("PLTE", Buffer.alloc(6))] }),
    text: png({ colorType: 2, extra: [chunk("tEXt", Buffer.alloc(200_000, "a"))] }),
    cut: png().subarray(0, 50),
    empty: Buffer.alloc(0),
  };
  for (const [name, image] of Object.entries(bad)) expect(await isDrawablePng(image, { bytes: 1_000_000 }), name).toBe(false);
});

it("decodes only as much as one gallery has room for", async () => {
  const room = { bytes: 40 }; // One image is 18 bytes.
  expect(await isDrawablePng(png(), room)).toBe(true);
  expect(await isDrawablePng(png(), room)).toBe(true);
  expect(await isDrawablePng(png(), room)).toBe(false);
  expect(await isDrawablePng(png({ colorType: 2 }), room)).toBe(true);
});
