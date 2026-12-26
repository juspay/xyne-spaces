import { describe, expect, it } from "vitest";
import { docxOf, ledger, LETTER, pptxOf, run, stateSize, TABLE, xlsxOf, zipOf } from "./__fixtures__/office-files.js";
import { docxToText, pptxToText, xlsxToText } from "./office-text.js";

const MB = 1024 * 1024;
const timed = async <T>(work: () => Promise<T>): Promise<T> => {
  const start = performance.now();
  const result = await work();
  expect(performance.now() - start).toBeLessThan(5000);
  return result;
};
const fill = (piece: string): string => piece.repeat(Math.ceil(MB / piece.length));

describe("ordinary files", () => {
  it("reads a letter with a table, tabs and breaks", async () => {
    expect(await docxToText(await docxOf(LETTER))).toBe(
      "Plan & budget\n\nFirst half\tsecond\nnext line\n\nName\n\tCost\n\nDesk\n\t€40 <net>\n\nEnd",
    );
  });

  it("reads a workbook: dates, shared and rich text, gaps, three sheets", async () => {
    expect(await xlsxToText(await ledger())).toBe(
      `--- Sheet: Q1 & Q2 ---\nDate,Rich text,,"Say ""hi"", ok"\n\n\n2026-01-01,2026-01-01 12:00,1234.5,TRUE\n,\n,,Date <x>,#DIV/0!\n\n` +
        `--- Sheet: Second ---\n"line one\nline two",7\n\n--- Sheet: Empty ---\n(empty)`,
    );
  });

  it("reads a deck with notes and a table", async () => {
    const deck = await pptxOf([run("Title &amp; more") + run("Body"), run("Two"), TABLE], { 2: run("Say this") });
    expect(await pptxToText(deck)).toBe(
      "--- Slide 1 ---\nTitle & moreBody\n\n--- Slide 2 ---\nTwo\n[Speaker notes] Say this\n\n--- Slide 3 ---\nCell oneCell two",
    );
  });

  it("gives nothing for a file that is none of these", async () => {
    for (const read of [docxToText, xlsxToText, pptxToText]) {
      expect(await read(Buffer.from("nope"))).toBeUndefined();
      expect(await read(await zipOf({ "a.txt": "x" }))).toBeUndefined();
    }
  });
});

describe("self-closing elements", () => {
  it("keep their place in a sheet and take no text from what follows", async () => {
    const rows = `<row r="1" ht="20"/><row r="2"><c r="A2" t="s"><v>1</v></c></row><row r="3"/><row r="4"><c r="A4"><v>4</v></c></row>`;
    expect(await xlsxToText(await xlsxOf({ S: rows }, "<si/><si><t>second</t></si>"))).toBe("--- Sheet: S ---\n\nsecond\n\n4");
  });
  it("add nothing to a document", async () => {
    expect(await docxToText(await docxOf(`<w:p><w:r><w:t xml:space="preserve"/><w:b/><w:t>x</w:t></w:r></w:p>`))).toBe("x");
  });
});

it("reads an attribute with a > in it", async () => {
  const file = await zipOf({
    "xl/workbook.xml": `<workbook><sheets><sheet name="First" r:id="r1"/><sheet name="A>B" d:id="r2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/styles.xml": `<numFmts><numFmt numFmtId="164" formatCode="[>999]#,##0;0"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs>`,
    "xl/worksheets/sheet1.xml": `<row><c s="1"><v>46023</v></c><c s="0"><v>5</v></c></row>`,
    "xl/worksheets/sheet2.xml": `<row><c><v>6</v></c></row>`,
  });
  expect(await xlsxToText(file)).toBe("--- Sheet: First ---\n2026-01-01,5\n\n--- Sheet: A>B ---\n6");
});

it("names a part that can't be read", async () => {
  const damaged = async (files: Record<string, string>, part: string): Promise<Buffer> => {
    const zip = await zipOf(files);
    const at = zip.indexOf(part) + part.length;
    return Buffer.concat([zip.subarray(0, at), Buffer.alloc(20, 0xff), zip.subarray(at + 20)]);
  };
  const long = (n: number) => `<row><c><v>${n}</v></c></row>${Array.from({ length: 200 }, (_, i) => `<!--${i * 7919}-->`).join("")}`;
  const book = {
    "xl/workbook.xml": `<sheet name="One" r:id="r1"/><sheet name="Two" r:id="r2"/>`,
    "xl/_rels/workbook.xml.rels": `<Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/>`,
    "xl/sharedStrings.xml": `<si><t>text</t></si>${long(0)}`,
    "xl/worksheets/sheet1.xml": long(1),
    "xl/worksheets/sheet2.xml": long(2),
  };
  expect(await xlsxToText(await damaged(book, "xl/worksheets/sheet1.xml"))).toBe("--- Sheet: One ---\n(this sheet could not be read)\n\n--- Sheet: Two ---\n2");
  expect(await xlsxToText(await damaged({ ...book, "xl/worksheets/sheet1.xml": `<row><c t="s"><v>0</v></c><c><v>1</v></c></row>` }, "xl/sharedStrings.xml"))).toBe(
    "(some of this workbook's shared texts could not be read: cells that use them are blank here)\n\n--- Sheet: One ---\n,1\n\n--- Sheet: Two ---\n2",
  );
  expect(await xlsxToText(await zipOf({ ...book, "xl/worksheets/sheet1.xml": "" }))).toMatch(/^--- Sheet: One ---\n\(this sheet could not be read\)\n\n--- Sheet: Two/);
  const { "xl/worksheets/sheet2.xml": _missing, ...rest } = book;
  expect(await xlsxToText(await zipOf(rest))).toMatch(/--- Sheet: Two ---\n\(this sheet could not be read\)$/);
  const deck = { "ppt/slides/slide1.xml": run("one") + long(1), "ppt/slides/slide02.xml": run("two") };
  expect(await pptxToText(await damaged(deck, "ppt/slides/slide1.xml"))).toBe("--- Slide 1 ---\n(this slide could not be read)\n\n--- Slide 2 ---\ntwo");
});

it("finds sheets by relationships with a prefix or a path from the same folder", async () => {
  const file = await zipOf({
    "xl/workbook.xml": `<sheet name="A" r:id="r1"/><sheet name="B" r:id="r2"/>`,
    "xl/_rels/workbook.xml.rels": `<pr:Relationships><pr:Relationship Id="r1" Target="./worksheets/one.xml"/><pr:Relationship Id="r2" Target="xl/worksheets/two.xml"/></pr:Relationships>`,
    "xl/worksheets/one.xml": `<row><c><v>1</v></c></row>`,
    "xl/worksheets/two.xml": `<row><c><v>2</v></c></row>`,
  });
  expect(await xlsxToText(file)).toBe("--- Sheet: A ---\n1\n\n--- Sheet: B ---\n2");
});

it("finds the notes of a slide with a zero before its number", async () => {
  const deck = await zipOf({ "ppt/slides/slide02.xml": run("two"), "ppt/notesSlides/notesSlide2.xml": run("say it") });
  expect(await pptxToText(deck)).toBe("--- Slide 2 ---\ntwo\n[Speaker notes] say it");
});

it("reads sheets whose relationships list the target before the id", async () => {
  const file = await zipOf({
    "xl/workbook.xml": `<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Target="/xl/worksheets/data.xml" Id="r1"/></Relationships>`,
    "xl/worksheets/data.xml": `<sheetData><row><c><v>5</v></c></row></sheetData>`,
  });
  expect(await xlsxToText(file)).toBe("--- Sheet: S ---\n5");
});

describe("workbooks with parts missing", () => {
  const cells = `<sheetData><row><c t="s"><v>0</v></c><c><v>5</v></c></row></sheetData>`;
  const relation = `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`;
  const book = (attribute = "r:id") => `<workbook><sheets><sheet name="Sales" ${attribute}="r1"/></sheets></workbook>`;

  it("says so when a cell uses a shared text that isn't there", async () => {
    for (const strings of ["", "<sst><si><t>cut"]) {
      const file = await zipOf({ "xl/workbook.xml": book("office-r.x:id"), "xl/_rels/workbook.xml.rels": relation, "xl/worksheets/sheet1.xml": cells, "xl/sharedStrings.xml": strings });
      expect(await xlsxToText(file)).toBe("(some of this workbook's shared texts could not be read: cells that use them are blank here)\n\n--- Sheet: Sales ---\n,5");
    }
  });
  it("reads the numbered sheets when the workbook lists none, and names the listed ones it can't find", async () => {
    expect(await xlsxToText(await zipOf({ "xl/workbook.xml": book(), "xl/worksheets/sheet1.xml": `<sheetData><row><c><v>5</v></c></row></sheetData>` }))).toBe("--- Sheet: Sales ---\n(this sheet could not be read)");
    const sheet = (n: number) => `<row><c><v>${n}</v></c></row>`;
    expect(await xlsxToText(await zipOf({ "xl/worksheets/sheet10.xml": sheet(10), "xl/worksheets/sheet2.xml": sheet(2) }))).toBe("--- Sheet: Sheet2 ---\n2\n\n--- Sheet: Sheet10 ---\n10");
  });
  it("names a sheet that can't be read, also when it is the only one", async () => {
    expect(await xlsxToText(await zipOf({ "xl/workbook.xml": book(), "xl/_rels/workbook.xml.rels": relation, "xl/worksheets/sheet1.xml": "" }))).toBe("--- Sheet: Sales ---\n(this sheet could not be read)");
  });
  it("names an empty slide part", async () => {
    const deck = await zipOf({ "ppt/slides/slide1.xml": "", "ppt/slides/slide2.xml": run("two") });
    expect(await pptxToText(deck)).toBe("--- Slide 1 ---\n(this slide could not be read)\n\n--- Slide 2 ---\ntwo");
  });
});

describe("large parts are read in one pass", () => {
  it.each(["<w:t", "<w:t ", "<w:t>", "<w:tab", "<w:br ", "<w:body>", " ", "\n"])("document: %j", async (piece) => {
    await timed(async () => docxToText(await docxOf(`<w:p><w:t>x</w:t></w:p>${fill(piece)}`)));
  });
  it("document: spaces in its text", async () => {
    expect(await timed(async () => docxToText(await docxOf(`<w:p><w:t>x${fill(" ")}y</w:t></w:p>`)))).toHaveLength(MB + 2);
  });
  it.each(["<row", "<row>", "<c", "<c>", `<row r="1"><c>`, "<row/>"])("sheet: %j", async (piece) => {
    await timed(async () => xlsxToText(await xlsxOf({ S: fill(piece), T: `<row>${fill(piece)}</row>` })));
  });
  it.each(["<si>", "<si", "<si><t"])("shared strings: %j", async (piece) => {
    await timed(async () => xlsxToText(await xlsxOf({ S: "" }, fill(piece))));
  });
  it.each(["<numFmt ", "<numFmts", `<numFmts><numFmt numFmtId="1" formatCode="${"[".repeat(MB)}"/></numFmts>`, "<cellXfs", "<cellXfs><xf"])("styles: %.20s", async (piece) => {
    const file = await zipOf({ "xl/styles.xml": fill(piece), "xl/workbook.xml": fill("<sheet "), "xl/_rels/workbook.xml.rels": fill("<Relationship Id=") });
    expect(await timed(() => xlsxToText(file))).toBeUndefined();
  });
  it.each(["<a:t", "<a:t ", '<a:t "', "<a:t '>"])("slide: %j", async (piece) => {
    expect(await timed(async () => pptxToText(await pptxOf([run("kept") + fill(piece)])))).toMatch(/^--- Slide 1 ---\nkept/);
  });
});

describe("sheets with far apart cells", () => {
  it("ignores cells and rows beyond Excel's maximum", async () => {
    const rows = `<row r="1"><c r="A1"><v>1</v></c><c r="ZZZZZZ1"><v>2</v></c><c r="XFE1"><v>3</v></c></row><row r="999999999"><c><v>4</v></c></row><row r="2"><c r="B2"><v>5</v></c></row>`;
    expect(await timed(async () => xlsxToText(await xlsxOf({ S: rows })))).toBe("--- Sheet: S ---\n1\n,5");
  });

  it("adds at most 10,000 blank rows in all, and says so once", async () => {
    const far = `<row r="9000"><c><v>1</v></c></row><row r="1048576"><c><v>2</v></c></row>`;
    const text = await timed(async () => xlsxToText(await xlsxOf({ S: far, T: far })));
    expect(text!.split("\n").filter((l) => l === "").length).toBeLessThanOrEqual(10_001);
    expect(text!.match(/blank rows follow and are skipped/g)).toHaveLength(1);
    expect(text).toMatch(/only 10000 are shown\)\n2\n\n--- Sheet: T ---\n1\n2$/);
  });

  it("stops at 20 million characters and says so", async () => {
    const text = await timed(async () => xlsxToText(await xlsxOf({ S: `<row><c r="XFD1"><v>1</v></c></row>`.repeat(20_000), T: `<row><c><v>1</v></c></row>` })));
    expect(text!.length).toBeLessThan(20_100_000);
    expect(text!.match(/\(the rest of this workbook is not shown/g)).toHaveLength(1);
    expect(text).toMatch(/\(the rest of this workbook is not shown: its text is over 20 million characters\)$/);
  });

  it("says so too when the text ends exactly between two sheets", async () => {
    const cell = (left: number) => `<row><c t="inlineStr"><is><t>${"x".repeat(20_000_000 - left)}</t></is></c></row>`;
    const read = async (left: number) => (await xlsxToText(await xlsxOf({ S: cell(left), T: `<row><c><v>1</v></c></row>` })))!.slice(-120);
    expect(await read(200)).toMatch(/--- Sheet: T ---\n1$/);
    expect(await read(60)).toMatch(/x\n\n\(the rest of this workbook is not shown[^)]*\)$/);
  });

  it.each(["x", '"'])("counts a shared string each time it is used, as it is given: %s", async (char) => {
    const file = await xlsxOf({ S: `<row><c t="s"><v>0</v></c></row>`.repeat(50_000) }, `<si><t>${char.repeat(MB)}</t></si>`);
    expect((await timed(() => xlsxToText(file)))!.length).toBeLessThan(20_100_000);
  });

  it("reads a sheet once, however often it is listed", async () => {
    const file = await zipOf({
      "xl/workbook.xml": `<workbook><sheets>${`<sheet name="S" r:id="r1"/>`.repeat(50_000)}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<sheetData><row><c><v>5</v></c></row></sheetData>${" ".repeat(MB)}`,
    });
    expect(await timed(() => xlsxToText(file))).toBe("--- Sheet: S ---\n5");
  });
});

it("says so when a part is over the limit, whatever its header states", async () => {
  const big = Buffer.alloc(51 * MB, " ");
  const message = "This file is too large to read here: a part of it is over 50 MB when unpacked.";
  await expect(docxToText(stateSize(await zipOf({ "word/document.xml": big }, "STORE"), 10))).rejects.toThrow(message);
  await expect(xlsxToText(await zipOf({ "xl/sharedStrings.xml": big }, "STORE"))).rejects.toThrow(message);
  await expect(pptxToText(await zipOf({ "ppt/slides/slide1.xml": big }, "STORE"))).rejects.toThrow(message);
  // Parts that aren't read don't count.
  expect(await docxToText(await zipOf({ "word/document.xml": "<w:t>x</w:t>", "word/media/a.bmp": big }, "STORE"))).toBe("x");
}, 30_000);
