/**
 * XLSX attachment decoder.
 *
 * Converts a user-uploaded .xlsx workbook into a multi-sheet markdown text
 * blob, so it can flow through the same `.context/<name>.md` path that .csv /
 * .md / .txt already use. The agent reads it via its file-read tool — we do
 * NOT pass it as vision content (it's not an image) and we do NOT keep the
 * binary on disk (the agent can't manipulate xlsx natively anyway).
 *
 * Safety caps prevent a 100k-row sheet from blowing the agent's token budget:
 * MAX_SHEETS sheets, MAX_ROWS rows per sheet, MAX_COLS cols per sheet, with
 * a footer noting truncation. Bad/corrupt xlsx → returns a one-line error
 * blob so the agent can still see the filename and skip cleanly.
 */
import type ExcelJS from "exceljs";
import { openWorkbook, type StreamedSheet } from "./workbook.js";

const MAX_SHEETS = 20;
const MAX_ROWS_PER_SHEET = 1000;
const MAX_COLS_PER_SHEET = 50;
const MAX_CELL_CHARS = 300;
const MAX_OMITTED_SHEET_NAMES = 100;
const ORIGINAL_FILE_NOTE =
  "The original workbook is saved next to this file under the same name without the .md suffix; read the rest from it in pieces (for example with a script in the sandbox).";

function cellToString(cell: ExcelJS.Cell): string {
  let s: string;
  const v: unknown = cell.value;
  if (v === null || v === undefined) {
    s = "";
  } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    s = String(v);
  } else if (v instanceof Date) {
    s = v.toISOString();
  } else if (typeof v === "object") {
    const obj = v as Record<string, unknown>;
    if ("richText" in obj && Array.isArray(obj["richText"])) {
      s = (obj["richText"] as Array<{ text?: string }>).map((p) => p.text ?? "").join("");
    } else if ("result" in obj && obj["result"] !== undefined && obj["result"] !== null) {
      s = String(obj["result"]);
    } else if ("text" in obj && typeof obj["text"] === "string") {
      s = obj["text"] as string;
    } else if ("hyperlink" in obj && typeof obj["hyperlink"] === "string") {
      s = String(obj["hyperlink"]);
    } else {
      try { s = JSON.stringify(v); } catch { s = ""; }
    }
  } else {
    s = String(v);
  }
  s = s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  if (s.length > MAX_CELL_CHARS) s = `${s.slice(0, MAX_CELL_CHARS)}…`;
  return s;
}

export async function xlsxBufferToMarkdown(buf: Buffer, fileName: string): Promise<string> {
  try {
    const wb = await openWorkbook(buf);
    const out = [`# ${fileName}`, "", ...("streamed" in wb ? await streamedToMarkdown(wb.streamed) : loadedToMarkdown(wb.sheets))];
    return out.join("\n");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `# ${fileName}\n\n_(failed to parse xlsx: ${msg})_\n`;
  }
}

/** What stands above the sheets when there are more than are shown. */
function sheetsNote(names: string[]): string[] {
  if (names.length <= MAX_SHEETS) return [];
  const omitted = names.slice(MAX_SHEETS);
  const listed = omitted.slice(0, MAX_OMITTED_SHEET_NAMES).join(", ");
  const more = omitted.length > MAX_OMITTED_SHEET_NAMES ? `, and ${omitted.length - MAX_OMITTED_SHEET_NAMES} more` : "";
  return [`_(${names.length} sheets total; showing the first ${MAX_SHEETS}. Not shown: ${listed}${more}.)_`, `_${ORIGINAL_FILE_NOTE}_`, ""];
}

function table(rows: string[][]): string[] {
  const [header = [], ...rest] = rows;
  return [header, header.map(() => "---"), ...rest].map((cells) => `| ${cells.join(" | ")} |`);
}

function rowCells(row: ExcelJS.Row, cols: number): string[] {
  return Array.from({ length: cols }, (_, c) => cellToString(row.getCell(c + 1)));
}

const nothingYet = (rows: number) => `_(nothing in the first ${rows} rows: this sheet's cells are further down. ${ORIGINAL_FILE_NOTE})_`;

/** A large workbook: the first rows of each sheet, read until there are enough to show. */
async function streamedToMarkdown(sheets: AsyncIterable<StreamedSheet>): Promise<string[]> {
  const names: string[] = [];
  const out: string[] = [];
  for await (const { name, rows } of sheets) {
    names.push(name);
    if (names.length > MAX_SHEETS) continue;
    const shown: ExcelJS.Row[] = [];
    let more = false;
    let cols = 0;
    for await (const row of rows) {
      more = row.number > MAX_ROWS_PER_SHEET;
      if (more) break;
      shown.push(row);
      cols = Math.max(cols, row.cellCount);
    }
    const last = more ? MAX_ROWS_PER_SHEET : (shown.at(-1)?.number ?? 0);
    const size = more ? `showing the first ${MAX_ROWS_PER_SHEET.toLocaleString("en-US")} rows, there are more` : `${last} rows × ${cols} cols`;
    out.push(`## Sheet: ${name} (${size})`, "");
    const colLimit = Math.min(cols, MAX_COLS_PER_SHEET);
    if (last === 0 || colLimit === 0) {
      out.push(more ? nothingYet(last) : "_(empty)_", "");
      continue;
    }
    const byNumber = new Map(shown.map((row) => [row.number, rowCells(row, colLimit)]));
    out.push(...table(Array.from({ length: last }, (_, i) => byNumber.get(i + 1) ?? Array<string>(colLimit).fill(""))));
    if (more || cols > colLimit) out.push("", `_(showing the first ${last} rows and ${colLimit} columns, there are more. ${ORIGINAL_FILE_NOTE})_`);
    out.push("");
  }
  return [...sheetsNote(names), ...out];
}

function loadedToMarkdown(allSheets: ExcelJS.Worksheet[]): string[] {
  const out = sheetsNote(allSheets.map((ws) => ws.name));
  for (const ws of allSheets.slice(0, MAX_SHEETS)) {
    // How far its values reach, not how many rows and columns have one.
    let firstRow = 0;
    let totalRows = 0;
    let totalCols = 0;
    ws.eachRow((row, number) => {
      row.eachCell((cell, col) => {
        if (cell.value === null || cell.value === undefined) return;
        firstRow ||= number;
        totalRows = number;
        totalCols = Math.max(totalCols, col);
      });
    });
    out.push(`## Sheet: ${ws.name} (${totalRows} rows × ${totalCols} cols)`);
    out.push("");

    const rowLimit = Math.min(totalRows, MAX_ROWS_PER_SHEET);
    const colLimit = Math.min(totalCols, MAX_COLS_PER_SHEET);
    if (rowLimit === 0 || colLimit === 0) {
      out.push("_(empty)_");
      out.push("");
      continue;
    }
    if (firstRow > rowLimit) {
      out.push(nothingYet(rowLimit), "");
      continue;
    }

    out.push(...table(Array.from({ length: rowLimit }, (_, i) => rowCells(ws.getRow(i + 1), colLimit))));

    if (totalRows > rowLimit || totalCols > colLimit) {
      out.push("");
      out.push(`_(truncated to ${rowLimit}×${colLimit} of ${totalRows}×${totalCols}. ${ORIGINAL_FILE_NOTE})_`);
    }
    out.push("");
  }

  return out;
}
