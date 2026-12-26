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
import { conversionFailure, ZipLimitError } from "./bounded-zip.js";
import { loadWorkbook, richTextOf } from "./workbook.js";
import { matchesAttachmentType, XLSX_ATTACHMENT } from "../attachment-types.js";

const MAX_SHEETS = 20;
const MAX_ROWS_PER_SHEET = 1000;
const MAX_COLS_PER_SHEET = 50;
const MAX_CELL_CHARS = 300;
const MAX_OMITTED_SHEET_NAMES = 100;
const ORIGINAL_FILE_NOTE =
  "If the original workbook is saved next to this file (the same name without the .md suffix), read the rest from it in pieces, for example with a script in the sandbox.";

export function isXlsxAttachment(fileName: string, mimeType?: string | null): boolean {
  return matchesAttachmentType(fileName, mimeType, XLSX_ATTACHMENT.mimeTypes, XLSX_ATTACHMENT.extensions);
}

function cellToString(cell: ExcelJS.Cell): string {
  let s: string;
  const v: unknown = cell.value;
  if (v === null || v === undefined) {
    s = "";
  } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    s = String(v);
  } else if (v instanceof Date) {
    s = Number.isNaN(v.getTime()) ? "(invalid date)" : v.toISOString();
  } else if (typeof v === "object") {
    const obj = v as Record<string, unknown>;
    if ("richText" in obj && Array.isArray(obj["richText"])) {
      s = richTextOf(obj["richText"] as Array<{ text?: string }>);
    } else if ("result" in obj && obj["result"] !== undefined && obj["result"] !== null) {
      const result = obj["result"];
      s = result instanceof Date && Number.isNaN(result.getTime()) ? "(invalid date)" : String(result);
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
  s = s.slice(0, 2 * MAX_CELL_CHARS + 2); // enough for MAX_CELL_CHARS after the line breaks are joined
  s = s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  if (s.length > MAX_CELL_CHARS) s = `${s.slice(0, MAX_CELL_CHARS)}…`;
  return s;
}

export async function xlsxBufferToMarkdown(buf: Buffer, fileName: string): Promise<string> {
  let wb: ExcelJS.Workbook;
  let note: string | undefined;
  try {
    ({ workbook: wb, note } = await loadWorkbook(buf));
  } catch (err) {
    if (err instanceof ZipLimitError) return `# ${fileName}\n\n_${conversionFailure(err)}_\n`;
    const msg = err instanceof Error ? err.message : String(err);
    return `# ${fileName}\n\n_(failed to parse xlsx: ${msg})_\n`;
  }

  const out: string[] = [`# ${fileName}`, ""];
  if (note) out.push(`_(${note}.)_`, "");
  const allSheets = wb.worksheets;
  const sheets = allSheets.slice(0, MAX_SHEETS);
  if (allSheets.length > MAX_SHEETS) {
    const omitted = allSheets.slice(MAX_SHEETS).map((ws) => ws.name);
    const listed = omitted.slice(0, MAX_OMITTED_SHEET_NAMES).join(", ");
    const more = omitted.length > MAX_OMITTED_SHEET_NAMES ? `, and ${omitted.length - MAX_OMITTED_SHEET_NAMES} more` : "";
    out.push(`_(${allSheets.length} sheets total; showing the first ${MAX_SHEETS}. Not shown: ${listed}${more}.)_`);
    out.push(`_${ORIGINAL_FILE_NOTE}_`);
    out.push("");
  }

  for (const ws of sheets) {
    const totalRows = ws.rowCount;
    const totalCols = ws.columnCount;
    out.push(`## Sheet: ${ws.name} (${totalRows} rows × ${totalCols} cols)`);
    out.push("");

    const rowLimit = Math.min(totalRows, MAX_ROWS_PER_SHEET);
    const colLimit = Math.min(totalCols, MAX_COLS_PER_SHEET);
    if (rowLimit === 0 || colLimit === 0) {
      out.push("_(empty)_");
      out.push("");
      continue;
    }

    const rows: string[][] = [];
    for (let r = 1; r <= rowLimit; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      for (let c = 1; c <= colLimit; c++) {
        cells.push(cellToString(row.getCell(c)));
      }
      rows.push(cells);
    }

    const header = rows[0] ?? [];
    out.push(`| ${header.join(" | ")} |`);
    out.push(`| ${header.map(() => "---").join(" | ")} |`);
    for (let i = 1; i < rows.length; i++) {
      out.push(`| ${(rows[i] ?? []).join(" | ")} |`);
    }

    if (totalRows > rowLimit || totalCols > colLimit) {
      out.push("");
      out.push(`_(truncated to ${rowLimit}×${colLimit} of ${totalRows}×${totalCols}. ${ORIGINAL_FILE_NOTE})_`);
    }
    out.push("");
  }

  return out.join("\n");
}
