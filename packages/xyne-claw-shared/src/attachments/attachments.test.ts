import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { docxOf, LETTER, pptxOf, run, TABLE, withZip64Record, xlsxOf, zipOf } from "./__fixtures__/office-files.js";
import { BoundedZip } from "./bounded-zip.js";
import { docxBufferToMarkdown } from "./docx.js";
import { xlsxToText } from "./office-text.js";
import { pptxBufferToMarkdown } from "./pptx.js";
import { loadWorkbook } from "./workbook.js";
import { xlsxBufferToMarkdown } from "./xlsx.js";
import { zipBufferToContextFiles } from "./zip.js";

const KB = 1024;
const MB = 1024 * KB;
const ORIGINAL = "If the original is saved next to this file (the same name without the .md suffix)";
const LETTER_MD =
  "# Plan & budget\n\nFirst __half\tsecond  \nnext line   __\n\nName\n\nCost\n\nDesk\n\n€40 <net>\n\nEnd\n\n<!-- [docx-attachment] mammoth flagged 1 warning(s) during conversion -->\n";

const openWorkbook = async (file: Buffer) => (await loadWorkbook(file)).workbook;

afterEach(() => vi.restoreAllMocks());

describe("documents", () => {
  it("converts a letter", async () => {
    expect(await docxBufferToMarkdown(await docxOf(LETTER), "l.docx")).toBe(LETTER_MD);
  });

  it("converts a deck with notes", async () => {
    const deck = await pptxOf([run("Title &amp; more") + run("Body"), run("Two")], { 2: run("Say this") });
    expect(await pptxBufferToMarkdown(deck, "d.pptx")).toBe("## Slide 1\n\nTitle & more Body\n\n---\n\n## Slide 2\n\nTwo\n\n_Speaker notes:_ Say this");
  });

  it("reads a table on a slide as the text of its cells", async () => {
    expect(await pptxBufferToMarkdown(await pptxOf([TABLE]), "t.pptx")).toBe("## Slide 1\n\nCell one Cell two");
  });

  it("reads a slide of 1 MB of opening tags in one pass", async () => {
    const start = performance.now();
    expect(await pptxBufferToMarkdown(await pptxOf(["<a:t".repeat(MB / 4)]), "d.pptx")).toBe("## Slide 1\n\n_(no text on this slide)_");
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("converts a workbook", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("People");
    ws.addRow(["Name", "Joined"]);
    ws.addRow([{ richText: [{ text: "A" }, { text: "da" }] }, new Date(Date.UTC(2026, 0, 2))]);
    wb.addWorksheet("Other").addRow([1, true]);
    expect(await xlsxBufferToMarkdown(Buffer.from(await wb.xlsx.writeBuffer()), "p.xlsx")).toBe(
      "# p.xlsx\n\n## Sheet: People (2 rows × 2 cols)\n\n| Name | Joined |\n| --- | --- |\n| Ada | 2026-01-02T00:00:00.000Z |\n\n## Sheet: Other (1 rows × 2 cols)\n\n| 1 | true |\n| --- | --- |\n",
    );
  });

  it("answers at once for a sheet with rows or columns past Excel's maximum", async () => {
    const start = performance.now();
    const read = async (row: string) => xlsxBufferToMarkdown(await xlsxOf({ S: row }), "p.xlsx");
    expect(await read(`<row r="999999999"><c r="A999999999"><v>4</v></c></row>`)).toContain(`sheet "S" has rows past Excel's maximum of 1,048,576`);
    expect(await read(`<row r="1"><c r="ZZZZZZ1"><v>2</v></c></row>`)).toContain("it is too wide to read here: its rows have more than 20,000,000 cells");
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("opens a workbook without expanding what isn't read, or merged ranges that are too large or too many", async () => {
    const start = performance.now();
    const row = `<row r="1"><c r="A1"><v>4</v></c></row>`;
    const read = async (rest: string) => xlsxBufferToMarkdown(await xlsxOf({ S: `</sheetData>${rest}<sheetData>${row}` }), "p.xlsx");
    expect(await read(`<dataValidations count="1"><dataValidation type="list" sqref="A1:XFD1048576"><formula1>"a"</formula1></dataValidation></dataValidations>`)).toContain("| 4 |");
    expect(await read(`<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>`)).toContain("| 4 | 4 |");
    for (const ref of ["A1:XFD1048576", "A1&#58;XFD1048576", "A1:XFD0001048576", "A1:xXFD1048576"]) {
      expect(await read(`<!--<mergeCell >--><mergeCells count="1"><mergeCell ref="${ref}"/></mergeCells>`)).toContain("| 4 |\n");
    }
    const many = Array.from({ length: 20_000 }, (_, i) => `<mergeCell ref="A${i + 1}:B${i + 1}"/>`).join("");
    const cut = await read(`<mergeCells>${many}</mergeCells>`);
    expect(cut).toContain("| 4 | 4 |");
    expect(cut).toContain("_(15000 merged ranges show their value in the first cell only: this workbook has more merged cells than are filled in here, 5,000 ranges or 1,000,000 cells.)_");
    const merged = async (refs: string) => (await openWorkbook(await xlsxOf({ S: `</sheetData><mergeCells>${refs}</mergeCells><sheetData>${row}` }))).worksheets[0]!;
    const first = await merged(many);
    expect([first.getCell("B5000").isMerged, first.getCell("B5001").isMerged]).toEqual([true, false]);
    const together = await merged(`<mergeCell ref="$A$1:$I$100000"/><mergeCell ref="K1:S100000"/><mergeCell ref="K1:L1"/>`);
    expect([together.getCell("I9").isMerged, together.getCell("K9").isMerged, together.getCell("L1").isMerged]).toEqual([true, false, true]);
    const named = await JSZip.loadAsync(await xlsxOf({ S: row }));
    const book = await named.file("xl/workbook.xml")!.async("string");
    named.file("xl/workbook.xml", book.replace("</workbook>", `<definedNames><definedName name="n">S!$A$1:$XFD$1048576</definedName></definedNames></workbook>`));
    expect(await xlsxBufferToMarkdown(await named.generateAsync({ type: "nodebuffer" }), "p.xlsx")).toContain("| 4 |");
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 30_000);

  it("opens a workbook whatever its sheet ids and row styles, and refuses one that is far too wide", async () => {
    const start = performance.now();
    const file = await JSZip.loadAsync(await xlsxOf({ S: `<row r="1" s="1"><c r="A1"><v>4</v></c></row>`, T: `<row r="1"><c r="A1"><v>5</v></c></row>` }));
    const book = await file.file("xl/workbook.xml")!.async("string");
    file.file("xl/workbook.xml", book.replace('sheetId="1"', 'sheetId="400000000"'));
    const loaded = await openWorkbook(await file.generateAsync({ type: "nodebuffer" }));
    expect(loaded.worksheets.map((sheet) => [sheet.name, sheet.getCell("A1").value])).toEqual([["S", 4], ["T", 5]]);
    expect(loaded.worksheets.map((sheet) => [sheet.id, sheet.getRow(1).numFmt])).toEqual([[1, undefined], [2, undefined]]);
    const wide = (row: number, cell = `<c r="$XFD$${row}"><v>1</v></c>`) => `<row r="${row}"><c r="A${row}"><v>4</v></c>${cell}</row>`;
    await expect(openWorkbook(await xlsxOf({ S: Array.from({ length: 1300 }, (_, i) => wide(i + 1)).join("") }))).rejects.toThrow("too wide");
    await expect(openWorkbook(await xlsxOf(Object.fromEntries(Array.from({ length: 62 }, (_, i) => [`S${i}`, wide(1)]))))).rejects.toThrow("too wide to read here: its sheets have more than 1,000,000 columns");
    // Blank cells at the end of a row don't make it wide, and a merge that would is left out.
    const styled = await openWorkbook(await xlsxOf({ S: Array.from({ length: 1300 }, (_, i) => wide(i + 1, `<c r="XFD${i + 1}" s="1"/>`)).join("") }));
    expect(styled.worksheets[0]!.getCell("A1300").value).toBe(4);
    const merge = await openWorkbook(await xlsxOf({ S: `${wide(1, "")}</sheetData><mergeCells><mergeCell ref="XFC1:XFD1300"/></mergeCells><sheetData>` }));
    expect(merge.worksheets[0]!.getCell("XFD9").isMerged).toBe(false);
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 30_000);

  it("shows a sheet up to its last value, whatever is blank before it", async () => {
    const text = await xlsxBufferToMarkdown(await xlsxOf({ S: `<row r="3"><c r="C3"><v>7</v></c><c r="F3" s="1"/></row><row r="9" s="1"/><row r="10"><c r="A10" s="1"/></row>` }), "p.xlsx");
    expect(text).toBe("# p.xlsx\n\n## Sheet: S (3 rows × 3 cols)\n\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  | 7 |\n");
  });

  it("names speaker notes that can't be read", async () => {
    const deck = await JSZip.loadAsync(await pptxOf([run("One")]));
    deck.file("ppt/notesSlides/notesSlide1.xml", "");
    expect(await pptxBufferToMarkdown(await deck.generateAsync({ type: "nodebuffer" }), "d.pptx")).toBe("## Slide 1\n\nOne\n\n_Speaker notes:_ (could not be read)");
  });

  it("leaves out sheet files the workbook doesn't list", async () => {
    const cell = (n: number) => `<row r="1"><c r="A1"><v>${n}</v></c></row>`;
    const file = await JSZip.loadAsync(await xlsxOf({ One: cell(1), Two: cell(2), Three: cell(3) }));
    const book = await file.file("xl/workbook.xml")!.async("string");
    const sheets = book.match(/<sheet [^>]*>/g)!;
    file.file("xl/workbook.xml", sheets.slice(0, 2).reduce((xml, sheet) => xml.split(sheet).join(""), book));
    expect((await openWorkbook(await file.generateAsync({ type: "nodebuffer" }))).worksheets.map((sheet) => sheet.name)).toEqual(["Three"]);
  });

  it("converts files whose archive has a Zip64 record it doesn't need", async () => {
    expect(await docxBufferToMarkdown(withZip64Record(await docxOf(LETTER)), "l.docx")).toBe(LETTER_MD);
    expect(await xlsxBufferToMarkdown(withZip64Record(await xlsxOf({ S: `<row r="1"><c r="A1"><v>4</v></c></row>` })), "p.xlsx")).toContain("| 4 |");
  });

  it("reads a document with very many different element names as plain text", async () => {
    const names = Array.from({ length: 2_001 }, (_, i) => `<w:n${i}/>`).join("");
    expect(await docxBufferToMarkdown(await docxOf(`<w:p><w:r><w:t>kept</w:t></w:r></w:p>${names}`), "l.docx")).toContain("it uses more than 2,000 different XML element names");
  });

  it("puts a rich text that many cells share together once", async () => {
    const start = performance.now();
    const rows = Array.from({ length: 1000 }, (_, r) => `<row r="${r + 1}">${[..."ABCDEFGHIJ"].map((c) => `<c r="${c}${r + 1}" t="s"><v>0</v></c>`).join("")}</row>`).join("");
    const text = await xlsxBufferToMarkdown(await xlsxOf({ S: rows }, `<si>${"<r><t>abcdefgh</t></r>".repeat(50_000)}</si>`), "p.xlsx");
    expect(text).toContain(`| ${"abcdefgh".repeat(40).slice(0, 300)}… |`);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("reads a document as plain text when it is too large to convert", async () => {
    const note = (limit: string) => `\n\n<!-- [docx-attachment] l.docx is given as plain text, without its formatting. This file is too large to read here: ${limit}. -->\n`;
    const letter = await JSZip.loadAsync(await docxOf(LETTER));
    letter.file("word/embeddings/b.bin", Buffer.alloc(51 * MB)); // not counted
    letter.file("word/a.bin", Buffer.alloc(51 * MB));
    expect(await docxBufferToMarkdown(await letter.generateAsync({ type: "nodebuffer" }), "l.docx")).toBe(
      `Plan & budget\n\nFirst half\tsecond\nnext line\n\nName\n\tCost\n\nDesk\n\t€40 <net>\n\nEnd${note("a part of it is over 50 MB when unpacked")}`,
    );
    expect(await docxBufferToMarkdown(await docxOf(`<w:p><w:r><w:t>kept</w:t></w:r></w:p>${"<w:p/>".repeat(500_000)}`), "l.docx")).toBe(`kept${note("it holds more than 500,000 XML elements")}`);
    expect(await docxBufferToMarkdown(await docxOf("<w:p/>".repeat(500_001)), "l.docx")).toContain("failed to convert l.docx: This file is too large to read here: it holds more than 500,000 XML elements.");
  }, 30_000);

  it("names a slide that can't be read and gives the others", async () => {
    const deck = await pptxOf([run("one") + "x".repeat(300), run("two")]);
    const at = deck.indexOf("ppt/slides/slide1.xml") + "ppt/slides/slide1.xml".length;
    deck.fill(0xff, at, at + 20);
    expect(await pptxBufferToMarkdown(deck, "d.pptx")).toBe("## Slide 1\n\n_(this slide could not be read)_\n\n---\n\n## Slide 2\n\ntwo");
  });

  it("names a document's images without their data", async () => {
    const image = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="p" descr="A chart"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId9" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const zip = await JSZip.loadAsync(await docxOf(`${image.repeat(3)}<w:p><w:r><w:t>After it</w:t></w:r></w:p>`));
    zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/a.png"/></Relationships>`);
    zip.file("word/media/a.png", Buffer.alloc(200_000, 1));
    const text = await docxBufferToMarkdown(await zip.generateAsync({ type: "nodebuffer" }), "l.docx");
    expect(text.match(/A chart/g)).toHaveLength(3);
    expect(text).toContain("After it");
    expect(text.length).toBeLessThan(1000);
  });

  it("gives the first rows of a sheet that is over the limit, and says so", async () => {
    const large = Array.from({ length: 60 }, (_, r) => `<row r="${r + 1}" x="${"-".repeat(MB)}"><c r="A${r + 1}"><v>${r + 1}</v></c></row>`).join("");
    const file = await xlsxOf({ Big: large, Small: `<row r="1"><c r="A1"><v>7</v></c></row>` });
    const upload = await xlsxBufferToMarkdown(file, "p.xlsx");
    expect(upload).toContain(`_(Too large to read whole: "Big". Only the first rows are here, and a number of rows counts only those.`);
    expect(upload).toMatch(/## Sheet: Big \(49 rows × 1 cols\)[^]*\| 49 \|\n\n## Sheet: Small \(1 rows × 1 cols\)\n\n\| 7 \|/);
    expect(await xlsxToText(file)).toMatch(/^--- Sheet: Big ---\n\(this sheet is too large to read whole: [^\n]*\)\n1\n2\n[^]*\n49\n\n--- Sheet: Small ---\n7$/);
  }, 30_000);

  it("answers with the limit for a file that is over it", async () => {
    const load = vi.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), "load");
    const part = Buffer.alloc(51 * MB, " ");
    const xlsx = await xlsxBufferToMarkdown(await zipOf({ "xl/worksheets/sheet1.xml": part }, "STORE"), "p.xlsx");
    expect(xlsx).toContain("This file is too large to read here: a part of it is over 50 MB when unpacked.");
    expect(xlsx).toContain(ORIGINAL);
    const half = part.subarray(0, 40 * MB);
    const total = await xlsxBufferToMarkdown(await zipOf({ a: half, b: half, c: half }, "STORE"), "p.xlsx");
    expect(total).toContain("it is over 100 MB when unpacked");
    expect(load).not.toHaveBeenCalled();

    for (const text of [
      await docxBufferToMarkdown(await zipOf({ "word/document.xml": part }, "STORE"), "l.docx"),
      await pptxBufferToMarkdown(await zipOf({ "ppt/slides/slide1.xml": part }, "STORE"), "d.pptx"),
    ]) {
      expect(text).toContain("over 50 MB when unpacked");
      expect(text).toContain(ORIGINAL);
    }
  }, 30_000);
});

describe("archives", () => {
  const opened = () => {
    const open = vi.spyOn(BoundedZip, "open");
    return async () => (await open.mock.results[0]!.value) as BoundedZip;
  };

  it("extracts what it can and lists the rest", async () => {
    const { files } = await zipBufferToContextFiles(await zipOf({ "a.txt": "hello", "b/c.docx": await docxOf(LETTER), "x.bin": "1", "n.zip": "1" }), "z.zip");
    expect(files[0]!.content).toMatch(
      /^# Archive: z\.zip\n\nEntries: 4\n\n\| Status \| Path \| Size \| Output \/ Reason \|\n\| --- \| --- \| --- \| --- \|\n\| extracted \| `a\.txt` \| 1 KB \| a\.txt \|\n\| extracted \| `b\/c\.docx` \| \d KB \| b\/c\.docx\.md \|\n\| skipped-nested-zip \| `n\.zip` \| — \| nested archives are not expanded \|\n\| skipped-binary \| `x\.bin` \| — \| unsupported type \|\n$/,
    );
    expect(files.slice(1)).toEqual([{ path: "a.txt", content: "hello" }, { path: "b/c.docx.md", content: LETTER_MD }]);
  });

  it("counts entries it skips, and unpacks nothing past the total", async () => {
    const zip = opened();
    const buf = await zipOf(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${i}.txt`, Buffer.alloc(60 * KB, " ")])));
    const { files, manifest } = await zipBufferToContextFiles(buf, "z.zip", { entries: 100, entryBytes: 50 * KB, totalBytes: 200 * KB });
    expect(manifest.map((m) => m.status)).toEqual(Array(10).fill("skipped-oversize"));
    expect(manifest[0]!.reason).toBe("> 51,200 bytes per-entry cap");
    expect(manifest[9]!.reason).toBe("total cap (204,800 bytes) reached");
    expect(files).toHaveLength(1);
    expect((await zip())["unpacked"]).toBeLessThanOrEqual(260 * KB);
  });

  it("keeps the files read before the total was reached", async () => {
    const buf = await zipOf({ "a.txt": "a".repeat(40 * KB), "b.txt": "b".repeat(40 * KB), "c.txt": "c" });
    const { files, manifest } = await zipBufferToContextFiles(buf, "z.zip", { entries: 100, entryBytes: 50 * KB, totalBytes: 70 * KB });
    expect(manifest.map((m) => m.status)).toEqual(["extracted", "skipped-oversize", "skipped-oversize"]);
    expect(files.map((f) => f.path)).toEqual(["_MANIFEST.md", "a.txt"]);
  });

  it("lists at most 1,000 entries, the extracted ones among them", async () => {
    const buf = await zipOf(Object.fromEntries([...Array.from({ length: 1200 }, (_, i) => [`a${i}.bin`, "x"]), ["z.txt", "hello"]]));
    const { files, manifest } = await zipBufferToContextFiles(buf, "z.zip");
    expect(manifest).toHaveLength(1201);
    const text = files[0]!.content;
    expect(text.match(/^\| (extracted|skipped)/gm)).toHaveLength(1000);
    expect(text).toContain("| extracted | `z.txt`");
    expect(text).toContain("\n201 more entries are not listed.\n");
  });

  it("says why an archive with too many entries is not opened", async () => {
    const { files } = await zipBufferToContextFiles(await zipOf({ a: "1", b: "2", c: "3" }), "z.zip", { entries: 2, entryBytes: KB, totalBytes: KB });
    expect(files[0]!.content).toContain("Failed to open: This file is too large to read here: it holds more than 2 entries.");
  });
});
