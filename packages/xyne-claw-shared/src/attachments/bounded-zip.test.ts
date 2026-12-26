import JSZip from "jszip";
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { stateSize, withZip64Record, zipOf } from "./__fixtures__/office-files.js";
import { BoundedZip, checkZip, ZIP_LIMITS } from "./bounded-zip.js";

const KB = 1024;
const limits = { entries: 10, entryBytes: 100 * KB, totalBytes: 250 * KB };

describe("BoundedZip", () => {
  it("reads files whole and knows which there are", async () => {
    const zip = await BoundedZip.open(await zipOf({ "a.txt": "héllo", "dir/b.txt": "", "dir/": "" }));
    expect(zip.names.sort()).toEqual(["a.txt", "dir/b.txt"]);
    expect((await zip.read("a.txt"))?.toString()).toBe("héllo");
    expect((await zip.read("dir/b.txt"))?.length).toBe(0);
    expect(await zip.read("c.txt")).toBeUndefined();
  });

  it("stops unpacking an entry soon after its limit", async () => {
    const zip = await BoundedZip.open(await zipOf({ "big.bin": randomBytes(2000 * KB) }), limits);
    await expect(zip.read("big.bin")).rejects.toThrow("This file is too large to read here: a part of it is over 102400 bytes when unpacked.");
    await new Promise((r) => setTimeout(r, 50));
    expect(zip["unpacked"]).toBeLessThan(150 * KB);
  });

  it("counts what comes out, not the size a header states", async () => {
    const buf = stateSize(await zipOf({ "big.bin": randomBytes(500 * KB) }), 10);
    const zip = await BoundedZip.open(buf, limits);
    await expect(zip.read("big.bin")).rejects.toMatchObject({ limit: "entryBytes" });
    await expect(checkZip(buf, limits)).rejects.toMatchObject({ limit: "entryBytes" });
  });

  it("counts all entries together, and unpacks nothing more past the total", async () => {
    const zip = await BoundedZip.open(await zipOf(Object.fromEntries([..."abcd"].map((n) => [n, randomBytes(90 * KB)]))), limits);
    await zip.read("a");
    await zip.read("b");
    await expect(zip.read("c")).rejects.toMatchObject({ limit: "totalBytes" });
    const spent = zip["unpacked"];
    await expect(zip.read("d")).rejects.toMatchObject({ limit: "totalBytes" });
    expect(zip["unpacked"]).toBe(spent);
  });

  it("refuses too many entries before JSZip opens the archive", async () => {
    const buf = await zipOf(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`${i}`, "x"])));
    const load = vi.spyOn(JSZip, "loadAsync");
    await expect(BoundedZip.open(buf, limits)).rejects.toThrow("it holds more than 10 entries");
    expect(load).not.toHaveBeenCalled();
    load.mockRestore();
    await expect(BoundedZip.open(buf, { ...limits, entries: 11 })).resolves.toBeDefined();
  });

  it("counts the entries of a Zip64 archive, in the directory JSZip reads", async () => {
    const buf = await zipOf(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`${i}`, "x"])));
    const both = withZip64Record(buf); // the real numbers in the ordinary record too
    const plain = Buffer.from(both);
    plain.fill(0xff, plain.length - 14, plain.length - 2);
    for (const zip of [plain, Buffer.concat([Buffer.from("before"), plain])]) {
      const load = vi.spyOn(JSZip, "loadAsync");
      await expect(BoundedZip.open(zip, limits)).rejects.toMatchObject({ limit: "entries" });
      expect(load).not.toHaveBeenCalled();
      load.mockRestore();
      expect((await BoundedZip.open(zip, { ...limits, entries: 11 })).names).toHaveLength(11);
    }
    await expect(BoundedZip.open(both, limits)).rejects.toMatchObject({ limit: "entries" });
    expect((await (await BoundedZip.open(both, { ...limits, entries: 11 })).read("3"))?.toString()).toBe("x");
  });

  it("counts a tag that starts at the end of a piece", async () => {
    const buf = await zipOf({ "a.xml": `${" ".repeat(16 * KB - 1)}<b/>` }, "STORE");
    await expect(checkZip(buf, { ...limits, tags: 0 })).rejects.toMatchObject({ limit: "tags" });
    await expect(checkZip(buf, { ...limits, tags: 1 })).resolves.toMatchObject({ cut: [] });
  });

  it("counts elements by any name, and the different names", async () => {
    const buf = await zipOf({ "a.xml": "<?xml?><!-- --><_><w:p/><w:p a='1'>x</w:p></_>" });
    await expect(checkZip(buf, { ...limits, tags: 2 })).rejects.toMatchObject({ limit: "tags" });
    await expect(checkZip(buf, { ...limits, tags: 3, tagNames: 1 })).rejects.toThrow("it uses more than 1 different XML element names");
    await expect(checkZip(buf, { ...limits, tags: 3, tagNames: 2 })).resolves.toMatchObject({ cut: [] });
    const names = (of: (i: number) => string) => zipOf({ "a.xml": Array.from({ length: 30 }, (_, i) => `<${of(i)}/>`).join("") });
    for (const of of [(i: number) => `é${i}`, (i: number) => `${"n".repeat(300)}${i}`]) {
      await expect(checkZip(await names(of), { ...limits, tagNames: 20 })).rejects.toMatchObject({ limit: "tagNames" });
    }
  });

  it("doesn't take a picture's bytes for elements", async () => {
    const grey = Buffer.concat([Buffer.from("BM"), Buffer.alloc(90 * KB, 0x3c)]);
    await expect(checkZip(await zipOf({ "word/media/a.bmp": grey }), { ...limits, tags: 100, tagNames: 1 })).resolves.toMatchObject({ cut: [] });
    await expect(checkZip(await zipOf({ "word/other.bin": `x${"<a/>".repeat(200)}` }), { ...limits, tags: 100 })).rejects.toMatchObject({ limit: "tags" });
  });

  it("settles on a damaged entry", async () => {
    const buf = await zipOf({ a: "some text ".repeat(500) + randomBytes(500).toString("hex") });
    buf.fill(0xff, 40, 200);
    await expect((await BoundedZip.open(buf, limits)).read("a")).rejects.toThrow();
    await expect(checkZip(buf, limits)).resolves.toMatchObject({ cut: [] });
  });

  it("names the real limits in megabytes", async () => {
    await expect(checkZip(await zipOf({ a: Buffer.alloc(ZIP_LIMITS.entryBytes + 1) }, "STORE"))).rejects.toThrow("a part of it is over 50 MB when unpacked");
  });
});

describe("checkZip", () => {
  const LIMITS = { entries: 20, entryBytes: 100 * KB, totalBytes: 250 * KB };
  const rows = (n: number, tag = "row") => `<${tag} r="1">${"x".repeat(1000)}</${tag}>`.repeat(n);
  const partsOf = async (file: Buffer) => {
    const zip = await BoundedZip.open(file);
    return async (name: string) => (await zip.read(name))?.toString();
  };

  it("doesn't count pictures, fonts and files inside, and hands them on empty", async () => {
    const big = Buffer.alloc(300 * KB, "a");
    const { file } = await checkZip(await zipOf({ "xl/media/a.png": big, "word/embeddings/b.xlsx": big, "ppt/fonts/c.fntdata": big, "docProps/thumbnail.jpeg": big, "word/document.xml": "<a/>" }), LIMITS);
    const read = await partsOf(file);
    expect([await read("xl/media/a.png"), await read("word/embeddings/b.xlsx"), await read("ppt/fonts/c.fntdata"), await read("docProps/thumbnail.jpeg"), await read("word/document.xml")]).toEqual(["", "", "", "", "<a/>"]);
  });

  it("ends a sheet after its last whole row before a limit", async () => {
    const { file, cut } = await checkZip(await zipOf({ "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows(200)}</sheetData></worksheet>`, "xl/worksheets/sheet2.xml": `<x:worksheet><x:sheetData>${rows(200, "x:row")}</x:sheetData></x:worksheet>` }), LIMITS);
    const read = await partsOf(file);
    expect(await read("xl/worksheets/sheet1.xml")).toMatch(/^<worksheet><sheetData>(<row r="1">x{1000}<\/row>)+<\/sheetData><\/worksheet>$/);
    expect(await read("xl/worksheets/sheet2.xml")).toMatch(/^<x:worksheet><x:sheetData>(<x:row r="1">x{1000}<\/x:row>)+<\/x:sheetData><\/x:worksheet>$/);
    expect(cut).toEqual(["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
  });

  it("gives no rows of a sheet after the total is used up, and refuses other parts over it", async () => {
    const sheet = `<worksheet><sheetData>${rows(90)}</sheetData></worksheet>`;
    const four = Object.fromEntries([1, 2, 3, 4].map((n) => [`xl/worksheets/sheet${n}.xml`, sheet]));
    const { file, cut } = await checkZip(await zipOf(four), LIMITS);
    const read = await partsOf(file);
    expect(await read("xl/worksheets/sheet4.xml")).toBe("<worksheet><sheetData></sheetData></worksheet>");
    expect(cut).toEqual(["xl/worksheets/sheet3.xml", "xl/worksheets/sheet4.xml"]);
    await expect(checkZip(await zipOf({ ...four, "xl/sharedStrings.xml": Buffer.alloc(101 * KB) }), LIMITS)).rejects.toMatchObject({ limit: "entryBytes" });
    await expect(checkZip(await zipOf({ "xl/worksheets/sheet1.xml": `<worksheet><row>${"x".repeat(101 * KB)}` }), LIMITS)).rejects.toMatchObject({ limit: "entryBytes" });
  });
});
