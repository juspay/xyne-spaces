import ExcelJS from "exceljs";
import { checkZip, WORKBOOK_LIMITS } from "./bounded-zip.js";
import { colIndexOf, EXCEL_MAX_ROWS } from "./ooxml-text.js";

/**
 * Merged ranges that are applied, which gives each of their cells the first one's value. ExcelJS
 * makes an object for every cell of a range and compares each range with all before it. The value
 * of a range past these limits is in its first cell only.
 */
const MAX_MERGES = 5_000;
const MAX_MERGED_CELLS = 1_000_000;
/** Columns up to each sheet's last one, and cells up to each row's last one, in the whole workbook: ExcelJS goes through them all, blank or not. */
const MAX_COLUMNS = 1_000_000;
const MAX_CELLS = 20_000_000;
/** Parts of a sheet that don't change its values, and that ExcelJS expands cell by cell or column by column. */
const NOT_READ = ["cols", "dataValidations"];

interface ParsedCell {
  address?: string;
  type?: number;
}

/** What ExcelJS has parsed from the file, before it builds the workbook from it. */
interface ParsedWorkbook {
  worksheets: Array<{
    /** Missing for a sheet's file that the workbook doesn't list. */
    id?: number;
    /** The number in its file's name. */
    sheetNo?: string;
    name: string;
    rows?: Array<{ number: number; style?: unknown; cells?: ParsedCell[] }>;
    mergeCells?: string[];
    media?: unknown[];
  }>;
  /** The sheets in tab order. */
  sheets?: Array<{ id: number }>;
  definedNames: unknown[];
}

/** The size of a merged range such as `A1:C5` and its last column; undefined when it isn't written as Excel does. */
function mergedRange(range: string): { rows: number; cells: number; lastColumn: number } | undefined {
  const [, c1, r1, c2, r2] = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6}):\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/.exec(range) ?? [];
  if (!c1 || !c2) return undefined;
  const rows = Math.abs(Number(r2) - Number(r1)) + 1;
  return { rows, cells: rows * (Math.abs(colIndexOf(c2) - colIndexOf(c1)) + 1), lastColumn: Math.max(colIndexOf(c1), colIndexOf(c2)) + 1 };
}

/** Takes the blank cells off a row's end (they only have a style) and gives the column of its last cell. */
function lastColumnOf(cells: ParsedCell[]): number {
  while (cells.length > 0 && (cells.at(-1)!.type === ExcelJS.ValueType.Null || cells.at(-1)!.type === ExcelJS.ValueType.Merge)) cells.pop();
  let last = 0;
  // ExcelJS reads only the letters and digits of an address, such as `$B$2`; a cell without one follows the cell before it.
  for (const { address } of cells) last = address ? Math.max(last, colIndexOf(address.replace(/[^A-Z\d]/g, "")) + 1) : last + 1;
  return last;
}

/** ExcelJS makes a list as long as the highest sheet id, whatever ids the file gives. It doesn't show a sheet without one. */
function numberSheets(parsed: ParsedWorkbook): void {
  parsed.worksheets = parsed.worksheets.filter((sheet) => sheet.id !== undefined);
  const ids = new Map<number, number>();
  for (const sheet of parsed.worksheets) {
    if (!ids.has(sheet.id!)) ids.set(sheet.id!, ids.size + 1);
    sheet.id = ids.get(sheet.id!)!;
  }
  for (const sheet of parsed.sheets ?? []) sheet.id = ids.get(sheet.id) ?? 0;
}

/** Takes out what ExcelJS would expand beyond the limits, and gives the number of merged ranges that aren't applied for them. */
function trim(parsed: ParsedWorkbook): number {
  parsed.definedNames = []; // named ranges don't change any value, and are expanded cell by cell
  numberSheets(parsed);
  let merges = 0;
  let skipped = 0;
  let merged = 0;
  let columns = 0;
  let cells = 0;
  for (const sheet of parsed.worksheets) {
    sheet.media = []; // pictures aren't shown
    let lastColumn = 0;
    for (const row of sheet.rows ?? []) {
      delete row.style; // copied for every row; a cell has its own
      const last = lastColumnOf(row.cells ?? []);
      cells += last;
      lastColumn = Math.max(lastColumn, last);
    }
    sheet.rows = (sheet.rows ?? []).filter((row) => row.cells?.length); // a row can have a style and no cell
    columns += lastColumn;
    if (cells > MAX_CELLS) throw new Error(`it is too wide to read here: its rows have more than ${MAX_CELLS.toLocaleString("en-US")} cells together, with the blank ones before a value`);
    if (columns > MAX_COLUMNS) throw new Error(`it is too wide to read here: its sheets have more than ${MAX_COLUMNS.toLocaleString("en-US")} columns together`);
    // ExcelJS walks every row number up to the last one.
    if (sheet.rows?.some((row) => row.number > EXCEL_MAX_ROWS)) {
      throw new Error(`sheet "${sheet.name}" has rows past Excel's maximum of ${EXCEL_MAX_ROWS.toLocaleString("en-US")}`);
    }
    sheet.mergeCells = (sheet.mergeCells ?? []).filter((range) => {
      const size = mergedRange(range);
      if (!size) return false;
      // It makes its rows, and the sheet, as wide as its last column.
      const wider = Math.max(0, size.lastColumn - lastColumn);
      if (merges >= MAX_MERGES || merged + size.cells > MAX_MERGED_CELLS || cells + size.rows * size.lastColumn > MAX_CELLS || columns + wider > MAX_COLUMNS) {
        skipped++;
        return false;
      }
      merges++;
      merged += size.cells;
      cells += size.rows * size.lastColumn;
      columns += wider;
      lastColumn += wider;
      return true;
    });
  }
  return skipped;
}

const setModel = Object.getOwnPropertyDescriptor(ExcelJS.Workbook.prototype, "model")!.set!;

const MAX_NAMES_IN_NOTE = 10;

function cutNote(names: string[]): string {
  const listed = names.slice(0, MAX_NAMES_IN_NOTE).map((name) => `"${name}"`).join(", ");
  const more = names.length > MAX_NAMES_IN_NOTE ? ` and ${names.length - MAX_NAMES_IN_NOTE} more` : "";
  return `Too large to read whole: ${listed}${more}. Only the first rows are here, and a number of rows counts only those. For the rest, a smaller file or a CSV export can be read`;
}

/** Opens a workbook with ExcelJS, within limits, with a note when a sheet is cut or some merged ranges aren't applied; throws ZipLimitError, before ExcelJS sees it, when it is too large. */
export async function loadWorkbook(buf: Buffer): Promise<{ workbook: ExcelJS.Workbook; note?: string }> {
  const { file, cut } = await checkZip(buf, WORKBOOK_LIMITS);
  const workbook = new ExcelJS.Workbook();
  let skipped = 0;
  let cutNames: string[] = [];
  // ExcelJS hands over what it has parsed by setting `model`.
  Object.defineProperty(workbook, "model", {
    set(parsed: ParsedWorkbook) {
      skipped = trim(parsed);
      cutNames = parsed.worksheets.filter((sheet) => cut.includes(`xl/worksheets/sheet${sheet.sheetNo}.xml`)).map((sheet) => sheet.name);
      setModel.call(workbook, parsed);
    },
  });
  // exceljs's `Buffer` type predates the generic one of @types/node.
  await workbook.xlsx.load(file as unknown as ArrayBuffer, { ignoreNodes: NOT_READ });
  const notes = cutNames.length > 0 ? [cutNote(cutNames)] : [];
  const limits = `${MAX_MERGES.toLocaleString("en-US")} ranges or ${MAX_MERGED_CELLS.toLocaleString("en-US")} cells`;
  if (skipped > 0) notes.push(`${skipped} merged ranges show their value in the first cell only: this workbook has more merged cells than are filled in here, ${limits}`);
  return notes.length > 0 ? { workbook, note: notes.join(". ") } : { workbook };
}

const joined = new WeakMap<object, string>();

/** The text of a rich text value, put together once: many cells can share one. */
export function richTextOf(runs: Array<{ text?: string }>): string {
  let text = joined.get(runs);
  if (text === undefined) {
    text = runs.map((run) => run.text ?? "").join("");
    joined.set(runs, text);
  }
  return text;
}
