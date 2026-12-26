/**
 * Text of .xlsx, .docx and .pptx files that come from a mailbox or a drive.
 *
 * For workbooks: shared strings are joined per <si> (rich text safe), date cells are turned from
 * serial numbers into ISO dates (1900 and 1904 systems, from styles.xml), cell references are
 * honoured so columns line up, and sheet names and order come from workbook.xml and its rels.
 *
 * Readers return `undefined` when the buffer isn't such a file, so callers can fall back, and
 * throw ZipLimitError when it is over a limit.
 */
import path from "node:path";
import { BoundedZip, ZipLimitError } from "./bounded-zip.js";
import { colIndexOf, decodeXmlEntities, elements, EXCEL_MAX_ROWS, readTag, textOfTag } from "./ooxml-text.js";

// ── Archive ──────────────────────────────────────────────────────────

/** `work`, with undefined for a damaged archive or entry. */
async function unlessDamaged<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof ZipLimitError) throw err;
    return undefined;
  }
}

const openOffice = (buffer: Buffer): Promise<BoundedZip | undefined> => unlessDamaged(BoundedZip.open(buffer));

async function readXml(zip: BoundedZip, name: string): Promise<string | undefined> {
  return (await unlessDamaged(zip.read(name)))?.toString("utf-8");
}

// ── Excel serial dates ───────────────────────────────────────────────

/**
 * Convert an Excel serial number to an ISO date (or date-time) string.
 * Uses the Unix-epoch anchor (serial 25569 = 1970-01-01 in the 1900 system),
 * which yields correct dates for all real-world (post-1900-03-01) values and
 * sidesteps the Excel 1900-leap-year bug.
 */
function excelSerialToDate(serial: number, date1904 = false): string {
  const epochSerial = date1904 ? 24107 : 25569; // serial of 1970-01-01
  const ms = Math.round((serial - epochSerial) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  const hasTime = Math.abs(serial - Math.trunc(serial)) > 1e-9;
  return hasTime ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}

// Builtin numFmt ids that are date/time formats (ECMA-376 §18.8.30).
const BUILTIN_DATE_FMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56,
  57, 58,
]);

/** Does a custom number-format code denote a date/time? (y/m/d/h/s tokens.) */
function isDateFormatCode(code: string): boolean {
  // Strip literals in quotes, escaped chars, [colors]/[conditions], and the
  // currency/locale bracket, then look for date tokens.
  const stripped = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^[\]]*\]/g, "");
  return /[ymdhs]/i.test(stripped);
}

/**
 * From styles.xml, build a predicate: does cell style index `s` format a date?
 * Maps cellXfs[s].numFmtId → builtin/custom date detection.
 */
function buildDateStyleTest(stylesXml: string): (styleIdx: number | undefined) => boolean {
  // Custom numFmts: id → is a date.
  const customDate = new Map<number, boolean>();
  for (const { attrs } of elements(firstInner(stylesXml, "numFmts"), "numFmt")) {
    const id = attrs.match(/\snumFmtId="(\d+)"/)?.[1];
    const code = attrs.match(/\sformatCode="([^"]*)"/)?.[1];
    if (id && code !== undefined) customDate.set(parseInt(id, 10), isDateFormatCode(decodeXmlEntities(code)));
  }

  // cellXfs: ordered list of numFmtId per style index.
  const numFmtIds: number[] = [];
  for (const { attrs } of elements(firstInner(stylesXml, "cellXfs"), "xf")) {
    numFmtIds.push(parseInt(attrs.match(/\snumFmtId="(\d+)"/)?.[1] ?? "0", 10));
  }

  return (styleIdx) => {
    const numFmtId = styleIdx == null ? undefined : numFmtIds[styleIdx];
    if (numFmtId == null) return false;
    return BUILTIN_DATE_FMTS.has(numFmtId) || (customDate.get(numFmtId) ?? false);
  };
}

function firstInner(xml: string, tag: string): string {
  for (const { inner } of elements(xml, tag)) return inner;
  return "";
}

// ── Worksheet parsing ────────────────────────────────────────────────

// Excel's own maximum sheet size; anything beyond it is ignored.
const MAX_COLUMNS = 16_384;
/** Blank rows added for gaps between rows, per workbook. */
const MAX_GAP_ROWS = 10_000;
/** Text per workbook as it is given, names, quotes and separators included: a few cells can stand for a very large table. */
const MAX_TEXT_CHARS = 20_000_000;

/** Before the rows, where a cut of the whole text leaves it. */
const CUT_SHEET = "(this sheet is too large to read whole: only its first rows are here. For the rest, a smaller file or a CSV export can be read)\n";

interface Workbook {
  sharedStrings: string[];
  /** Set once a cell uses a shared string that isn't there. */
  stringMissing: boolean;
  isDateStyle: (s: number | undefined) => boolean;
  date1904: boolean;
  gapRowsLeft: number;
  /** Below 0 once the text is used up: nothing more is shown. */
  charsLeft: number;
}

function cellText(attrs: string, inner: string, book: Workbook): string {
  const type = attrs.match(/\st="([^"]+)"/)?.[1];
  if (type === "inlineStr") return textOfTag(inner, "t");
  const raw = decodeXmlEntities(firstInner(inner, "v"));
  if (type === "s") {
    const text = book.sharedStrings[parseInt(raw, 10)];
    if (text === undefined && raw !== "") book.stringMissing = true;
    return text ?? "";
  }
  if (type === "b") return raw.trim() === "1" ? "TRUE" : "FALSE";
  if (type === "str" || type === "e" || raw === "") return raw;
  const styleIdx = attrs.match(/\ss="(\d+)"/)?.[1];
  if (!styleIdx || !book.isDateStyle(parseInt(styleIdx, 10))) return raw;
  const serial = Number(raw);
  return Number.isFinite(serial) ? excelSerialToDate(serial, book.date1904) : raw;
}

/** A row's cells by column. */
function parseRow(xml: string, book: Workbook): Map<number, string> {
  const cells = new Map<number, string>();
  for (const { attrs, inner } of elements(xml, "c")) {
    const ref = attrs.match(/\sr="([A-Z]+\d+)"/)?.[1];
    const col = ref ? colIndexOf(ref) : cells.size;
    if (col < MAX_COLUMNS) cells.set(col, cellText(attrs, inner, book));
  }
  return cells;
}

/** A sheet's rows as CSV lines. */
function parseSheet(xml: string, book: Workbook): string[] {
  const rows: string[] = [];
  // Blank rows wait here until a row with text follows, so trailing ones are never built.
  let blanks: Array<{ gap: number } | { width: number }> = [];
  let nextRow = 1;

  /** Adds a row of `width` columns; false once the workbook's text is used up. */
  const add = (width: number, cells: Map<number, string>): boolean => {
    book.charsLeft -= Math.max(width, 1);
    const row = new Array<string>(book.charsLeft < 0 ? 0 : width).fill("");
    for (const [col, text] of cells) {
      if (book.charsLeft < 0) break;
      row[col] = csvEscape(text);
      book.charsLeft -= row[col].length;
    }
    if (book.charsLeft < 0) return false;
    rows.push(row.join(","));
    return true;
  };

  /** Blank rows for a gap, so the rows after it keep their position. */
  const addGap = (gap: number): void => {
    if (book.gapRowsLeft < 0) return;
    const added = Math.min(gap, book.gapRowsLeft, Math.max(0, book.charsLeft));
    for (let i = 0; i < added; i++) rows.push("");
    book.charsLeft -= added;
    book.gapRowsLeft -= gap;
    if (book.gapRowsLeft < 0) rows.push(`(more blank rows follow and are skipped: only ${MAX_GAP_ROWS} are shown)`);
  };

  for (const { attrs, inner } of elements(xml, "row")) {
    const rowNum = parseInt(attrs.match(/\sr="(\d+)"/)?.[1] ?? String(nextRow), 10);
    if (rowNum > EXCEL_MAX_ROWS) continue;
    if (rowNum > nextRow) blanks.push({ gap: rowNum - nextRow });
    nextRow = rowNum + 1;

    const cells = parseRow(inner, book);
    let width = 0;
    let blank = true;
    for (const [col, text] of cells) {
      width = Math.max(width, col + 1);
      if (text !== "") blank = false;
    }
    if (blank) {
      blanks.push({ width });
      continue;
    }
    for (const b of blanks) {
      if ("gap" in b) addGap(b.gap);
      else if (!add(b.width, new Map())) return rows;
    }
    blanks = [];
    if (!add(width, cells)) return rows;
  }
  return rows;
}

// ── XLSX ─────────────────────────────────────────────────────────────

/** The files a relationships part of `xl/workbook.xml` names, by id. */
function relationTargets(xml: string): Map<string, string> {
  const targets = new Map<string, string>();
  const opening = /<(?:[\w.-]+:)?Relationship(?=[\s/>])/g;
  for (let m = opening.exec(xml); m; m = opening.exec(xml)) {
    const tag = readTag(xml, opening.lastIndex);
    if (!tag) break;
    opening.lastIndex = tag.end;
    const id = tag.attrs.match(/\sId="([^"]+)"/)?.[1];
    const target = tag.attrs.match(/\sTarget="([^"]+)"/)?.[1];
    // Relative to xl/, or to the archive with a leading slash; some writers leave that slash out.
    if (id && target) targets.set(id, path.posix.normalize(/^\/?xl\//.test(target) || target.startsWith("/") ? target.replace(/^\//, "") : `xl/${target}`));
  }
  return targets;
}

/** Sheets in tab order with the name of their XML file; "" when that isn't said. */
async function listSheets(zip: BoundedZip, workbookXml: string): Promise<Array<{ name: string; file: string }>> {
  const targets = relationTargets((await readXml(zip, "xl/_rels/workbook.xml.rels")) ?? "");
  const sheets: Array<{ name: string; file: string }> = [];
  for (const { attrs } of elements(workbookXml, "sheet")) {
    const name = decodeXmlEntities(attrs.match(/\sname="([^"]*)"/)?.[1] ?? `Sheet${sheets.length + 1}`);
    sheets.push({ name, file: targets.get(attrs.match(/\s[\w.-]+:id="([^"]+)"/)?.[1] ?? "") ?? "" });
  }
  if (sheets.length > 0) return sheets;

  // The workbook lists no sheets: take sheetN.xml in order.
  return zip.names
    .flatMap((file) => {
      const n = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(file)?.[1];
      return n ? [{ name: `Sheet${n}`, file, n: Number(n) }] : [];
    })
    .sort((a, b) => a.n - b.n);
}

function csvEscape(cell: string): string {
  return /[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Render an .xlsx buffer as CSV-like text with real sheet-name headers. */
export async function xlsxToText(buffer: Buffer): Promise<string | undefined> {
  const zip = await openOffice(buffer);
  if (!zip) return undefined;

  const sharedStrings: string[] = [];
  for (const { inner } of elements((await readXml(zip, "xl/sharedStrings.xml")) ?? "", "si")) sharedStrings.push(textOfTag(inner, "t"));
  const workbookXml = (await readXml(zip, "xl/workbook.xml")) ?? "";
  const book: Workbook = {
    sharedStrings,
    stringMissing: false,
    isDateStyle: buildDateStyleTest((await readXml(zip, "xl/styles.xml")) ?? ""),
    date1904: /date1904="(1|true)"/i.test(workbookXml),
    gapRowsLeft: MAX_GAP_ROWS,
    charsLeft: MAX_TEXT_CHARS,
  };

  const parts: string[] = [];
  const seen = new Set<string>();
  for (const { name, file } of await listSheets(zip, workbookXml)) {
    if (file && seen.has(file)) continue; // listed twice
    seen.add(file);
    book.charsLeft -= `--- Sheet: ${name} ---\n(this sheet could not be read)\n\n`.length;
    if (book.charsLeft < 0) break;
    const sheet = file ? await unlessDamaged(zip.readSheet(file)) : undefined;
    if (sheet?.cut) book.charsLeft -= CUT_SHEET.length;
    const rows = sheet?.xml.length ? parseSheet(sheet.xml.toString("utf-8"), book) : ["(this sheet could not be read)"];
    parts.push(`--- Sheet: ${name} ---\n${sheet?.cut ? CUT_SHEET : ""}${rows.length > 0 ? rows.join("\n") : "(empty)"}`);
    if (book.charsLeft < 0) break;
  }
  if (seen.size === 0) return undefined;
  if (book.stringMissing) parts.unshift("(some of this workbook's shared texts could not be read: cells that use them are blank here)");
  if (book.charsLeft < 0) parts.push(`(the rest of this workbook is not shown: its text is over ${MAX_TEXT_CHARS / 1_000_000} million characters)`);
  return parts.join("\n\n");
}

// ── DOCX ─────────────────────────────────────────────────────────────

/** Extract readable text from a .docx buffer (paragraphs, tabs, breaks, tables). */
export async function docxToText(buffer: Buffer): Promise<string | undefined> {
  const zip = await openOffice(buffer);
  const xml = zip && (await readXml(zip, "word/document.xml"));
  if (!xml) return undefined;

  // Text, and the marks that stand for white space, in document order.
  const marks = /<w:(t|tab|br)(?=[\s/>])|<\/w:(p|tr|tc)>|[\n\t]+/g;
  const out: string[] = [];
  for (let m = marks.exec(xml); m; m = marks.exec(xml)) {
    const [whole, opening, closing] = m;
    if (!opening) {
      out.push(closing === undefined ? whole : closing === "tc" ? "\t" : "\n");
      continue;
    }
    const tag = readTag(xml, marks.lastIndex);
    if (!tag) break;
    marks.lastIndex = tag.end;
    if (opening !== "t") {
      if (tag.selfClosing) out.push(opening === "tab" ? "\t" : "\n");
    } else if (!tag.selfClosing) {
      const end = xml.indexOf("</w:t>", tag.end);
      if (end < 0) break;
      out.push(decodeXmlEntities(xml.slice(tag.end, end)));
      marks.lastIndex = end + "</w:t>".length;
    }
  }
  return out.join("").replace(/(?<![ \t])[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ── PPTX ─────────────────────────────────────────────────────────────

/** Extract text from a .pptx buffer, per slide, including speaker notes. */
export async function pptxToText(buffer: Buffer): Promise<string | undefined> {
  const zip = await openOffice(buffer);
  if (!zip) return undefined;

  const slides = zip.names
    .flatMap((name) => name.match(/^ppt\/slides\/slide(\d+)\.xml$/)?.[1] ?? [])
    .sort((a, b) => Number(a) - Number(b));

  const parts: string[] = [];
  for (const n of slides) {
    const xml = await readXml(zip, `ppt/slides/slide${n}.xml`);
    const notesXml = (await readXml(zip, `ppt/notesSlides/notesSlide${n}.xml`)) ?? (await readXml(zip, `ppt/notesSlides/notesSlide${Number(n)}.xml`));
    const notes = textOfTag(notesXml ?? "", "a:t");
    let block = `--- Slide ${Number(n)} ---\n${xml ? textOfTag(xml, "a:t") : "(this slide could not be read)"}`;
    if (notes.trim()) block += `\n[Speaker notes] ${notes}`;
    parts.push(block);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
