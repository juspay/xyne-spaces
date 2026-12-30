import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { extractXlsxText } from "../mcp/spaces-tools/knowledge-base/xlsx.js";
import { pdfText } from "./pdf.js";
import { xlsxBufferToMarkdown } from "./xlsx.js";
import { zipBufferToContextFiles } from "./zip.js";

describe("a workbook that unpacks to more than is loaded whole", () => {
  let file: Buffer;
  beforeAll(async () => {
    const out = new PassThrough();
    const bytes = buffer(out);
    const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: true });
    const first = wb.addWorksheet("First");
    first.getColumn(2).numFmt = "yyyy-mm-dd";
    for (let i = 1; i <= 40_000; i++) first.addRow([`river ${i}`, new Date(Date.UTC(2026, 2, 4)), i, ...Array<number>(12).fill(i + 0.25)]).commit();
    first.commit();
    const second = wb.addWorksheet("Second");
    second.addRow(["last sheet"]).commit();
    const low = wb.addWorksheet("Low");
    low.getRow(1_500).getCell(1).value = "far down";
    low.commit();
    await wb.commit();
    file = await bytes;
  }, 60_000);

  it("shows the first rows of every sheet and says there are more", async () => {
    const md = await xlsxBufferToMarkdown(file, "plan.xlsx");
    expect(md).toContain("## Sheet: First (showing the first 1,000 rows, there are more)");
    expect(md).toMatch(/\| river 1 \| 2026-03-04[^|]* \| 1 \| 1\.25 \|/);
    expect(md).toContain("| river 1000 |");
    expect(md).not.toContain("| river 1001 |");
    expect(md).toContain("| last sheet |");
    expect(md).toMatch(/## Sheet: Low \([^)]*\)\n\n_\(nothing in the first 1000 rows: .*original workbook/);
  }, 60_000);

  it("gives a knowledge base file's cells up to its limit", async () => {
    const text = await extractXlsxText(file, "plan.xlsx");
    expect(text).toContain("### Sheet: First\nRow 1: A1: river 1 |");
    expect(text.length).toBeLessThan(110_000);
  }, 60_000);
});

it("a sheet whose first cells are far down says so, and one with a gap shows all of its rows", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Low").getCell("A1500").value = "far down";
  const gap = wb.addWorksheet("Gap");
  gap.getCell("A1").value = "top";
  gap.getCell("C5").value = "corner";
  gap.mergeCells("AX1001:AY1001");
  const md = await xlsxBufferToMarkdown(Buffer.from(await wb.xlsx.writeBuffer()), "plan.xlsx");
  expect(md).toMatch(/## Sheet: Low \(1500 rows × 1 cols\)\n\n_\(nothing in the first 1000 rows/);
  expect(md).toContain("## Sheet: Gap (5 rows × 3 cols)");
  expect(md).toContain("corner");
});

describe("an archive", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps what was read when its time is up, and lists the rest", async () => {
    const zip = new JSZip();
    for (const name of ["a.txt", "b.txt", "c.txt"]) zip.file(name, name);
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    const now = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(1).mockReturnValue(20_001);
    const { files, manifest } = await zipBufferToContextFiles(bytes, "a.zip");
    now.mockRestore();
    expect(files.map((f) => f.path)).toEqual(["_MANIFEST.md", "a.txt"]);
    expect(manifest.map((m) => m.status)).toEqual(["extracted", "skipped-time", "skipped-time"]);
    expect(files[0]!.content).toContain("| skipped-time | `b.txt` |");
  });

  it("gives the start of a long entry, and keeps the whole of a short one", async () => {
    const zip = new JSZip();
    zip.file("long.txt", "é".repeat(3 * 1024 * 1024));
    zip.file("short.txt", "short");
    const { files } = await zipBufferToContextFiles(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), "a.zip");
    const content = (name: string) => files.find((f) => f.path.endsWith(name))?.content ?? "";
    expect(content("short.txt")).toBe("short");
    expect(content("long.txt")).toMatch(/^é+[^é]/);
    expect(Buffer.byteLength(content("long.txt"))).toBeLessThan(2.1 * 1024 * 1024);
  });
});

it("a file that isn't a PDF has no text to give", async () => {
  await expect(pdfText(Buffer.from("not a pdf"))).rejects.toThrow();
});
