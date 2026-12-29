/**
 * A workbook's sheets, in tab order. ExcelJS loads a normal one whole. A large one is read row by
 * row, so a caller can stop after the rows it shows; how many rows there are is then not known, and
 * a merged cell's value is only in its first cell.
 */
import { PassThrough, Readable } from "node:stream";
import ExcelJS from "exceljs";
import JSZip from "jszip";

/** The XML a workbook may unpack to and still be loaded whole (ExcelJS takes some 10 times as much memory). */
const MAX_LOADED_BYTES = 20 * 1024 * 1024;

export interface StreamedSheet {
  name: string;
  rows: AsyncIterable<ExcelJS.Row>;
}

export type OpenedWorkbook = { sheets: ExcelJS.Worksheet[] } | { streamed: AsyncIterable<StreamedSheet> };

/** What ExcelJS's streaming reader uses for each part of the file. Its own reading order needs temporary files. */
interface PartReader {
  sharedStrings?: unknown[];
  workbookRels?: Array<{ Id: string; Target: string }>;
  model: { sheets?: Array<{ name: string; rId: string }> };
  _parseRels(part: NodeJS.ReadableStream): Promise<void>;
  _parseWorkbook(part: NodeJS.ReadableStream): Promise<void>;
  _parseStyles(part: NodeJS.ReadableStream): Promise<void>;
  _parseSharedStrings(part: NodeJS.ReadableStream): AsyncIterable<unknown>;
  _parseWorksheet(part: AsyncIterable<unknown>, id: string): Iterable<{ value: AsyncIterable<ExcelJS.Row> }>;
}

const unpackedSize = (file: JSZip.JSZipObject) => (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;

export async function openWorkbook(buf: Buffer): Promise<OpenedWorkbook> {
  const zip = await JSZip.loadAsync(buf);
  const size = zip.file(/^xl\/(worksheets\/[^/]+|sharedStrings|styles)\.xml$/).reduce((sum, f) => sum + unpackedSize(f), 0);
  if (size > MAX_LOADED_BYTES) return { streamed: streamedSheets(zip) };
  const wb = new ExcelJS.Workbook();
  // exceljs's `Buffer` typedef predates @types/node's generic
  // Buffer<ArrayBufferLike> in TS 5.7. Both shapes work at runtime; cast
  // through unknown to satisfy the older signature.
  await wb.xlsx.load(buf as unknown as any);
  return { sheets: wb.worksheets };
}

async function* streamedSheets(zip: JSZip): AsyncIterable<StreamedSheet> {
  const part = (path: string) => zip.file(path)?.nodeStream();
  const options = { worksheets: "emit", sharedStrings: "cache", hyperlinks: "ignore", styles: "cache" } as const;
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([]), options) as unknown as PartReader;
  const [rels, book, styles, strings] = ["_rels/workbook.xml.rels", "workbook.xml", "styles.xml", "sharedStrings.xml"].map((p) => part(`xl/${p}`));
  if (!rels || !book) throw new Error("the workbook has no list of its sheets");
  await reader._parseRels(rels);
  await reader._parseWorkbook(book);
  if (styles) await reader._parseStyles(styles);
  if (strings) for await (const _ of reader._parseSharedStrings(strings));
  for (const { name, rId } of reader.model.sheets ?? []) {
    const target = reader.workbookRels?.find((r) => r.Id === rId)?.Target ?? "";
    const sheet = part(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    if (!sheet) continue;
    for (const { value } of reader._parseWorksheet(sheet.pipe(new PassThrough()), rId)) yield { name, rows: value };
  }
}
