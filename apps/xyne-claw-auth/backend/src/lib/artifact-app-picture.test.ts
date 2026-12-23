import { describe, expect, it } from "vitest";
import { MAX_PICTURE_BYTES, pictureMimeTypeOf, picturePathFor, readPicture } from "./artifact-app-picture.js";

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

describe("readPicture", () => {
  it("reads a PNG's size", () => {
    expect(readPicture(png(960, 420))).toEqual({ mimeType: "image/png", width: 960, height: 420 });
  });

  it("reads a JPEG's size past its other segments", () => {
    expect(readPicture(jpeg(800, 350))).toEqual({ mimeType: "image/jpeg", width: 800, height: 350 });
  });

  it("refuses anything that is not a PNG or JPEG", () => {
    expect(readPicture(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(readPicture(Buffer.from("GIF89a"))).toBeNull();
    expect(readPicture(Buffer.alloc(0))).toBeNull();
    expect(readPicture(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull();
  });

  it("refuses pictures that are too big or too small", () => {
    expect(readPicture(png(5000, 400))).toBeNull();
    expect(readPicture(png(400, 8))).toBeNull();
    expect(readPicture(Buffer.concat([png(960, 420), Buffer.alloc(MAX_PICTURE_BYTES)]))).toBeNull();
  });
});

describe("picture paths", () => {
  it("keeps each picture under its app and names its type", () => {
    const path = picturePathFor("app-1", "ver-2", "image/png");
    expect(path).toMatch(/^artifact-apps\/app-1\/pictures\/ver-2-[0-9a-f-]+\.png$/);
    expect(pictureMimeTypeOf(path)).toBe("image/png");
    expect(pictureMimeTypeOf(picturePathFor("app-1", "ver-2", "image/jpeg"))).toBe("image/jpeg");
  });
});
