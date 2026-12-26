import type ExcelJS from "exceljs";
import { loadWorkbook, richTextOf } from "../../../attachments/workbook.js";

const XLSX_CONTENT_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroenabled.12",
]);

export function isXlsxFile(contentType: string, fileName: string): boolean {
  const normalizedContentType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const normalizedFileName = fileName.toLowerCase();
  return (
    XLSX_CONTENT_TYPES.has(normalizedContentType) ||
    normalizedFileName.endsWith(".xlsx") ||
    normalizedFileName.endsWith(".xlsm")
  );
}

function stringifyCellValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "(invalid date)" : value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("richText" in value && Array.isArray(value.richText)) {
      return richTextOf(value.richText);
    }
    if ("formula" in value) {
      const result = "result" in value ? stringifyCellValue(value.result as ExcelJS.CellValue) : "";
      return result ? `${result} (formula: =${value.formula})` : `=${value.formula}`;
    }
    if ("hyperlink" in value) {
      const text = "text" in value && typeof value.text === "string" ? value.text : "";
      return text && text !== value.hyperlink ? `${text} (${value.hyperlink})` : String(value.hyperlink);
    }
    if ("error" in value) return String(value.error);
  }
  return String(value);
}

const MAX_TEXT_CHARS = 100_000;
/** Characters looked at, blank cells included, and row numbers walked: neither has to end up in the text. */
const MAX_READ_CHARS = 1_000_000;
const MAX_ROWS_WALKED = 20_000_000;

export async function extractXlsxText(buffer: Buffer, fileName: string): Promise<string> {
  const { workbook, note } = await loadWorkbook(buffer);

  const lines: string[] = [`## ${fileName}`, "", "_Extracted from Excel workbook._"];
  if (note) lines.push(`_${note}._`);
  let written = 0;
  let read = 0;
  let walked = 0;
  // Past a limit, the rest is not put together only to be cut.
  const full = (): boolean => written > MAX_TEXT_CHARS || read > MAX_READ_CHARS || walked > MAX_ROWS_WALKED;
  for (const worksheet of workbook.worksheets) {
    walked += worksheet.rowCount; // each one up to the last, blank or not
    if (full()) break;
    lines.push("", `### Sheet: ${worksheet.name}`);
    written += worksheet.name.length;
    let nonEmptyRows = 0;
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (full()) return;
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (full()) return;
        const value = stringifyCellValue(cell.value);
        read += value.length;
        const shown = value.trim();
        if (!shown) return;
        const text = `${worksheet.getColumn(colNumber).letter}${rowNumber}: ${shown.replace(/\r?\n/g, " ")}`;
        cells.push(text);
        written += text.length;
      });
      if (cells.length > 0) {
        nonEmptyRows++;
        lines.push(`Row ${rowNumber}: ${cells.join(" | ")}`);
      }
    });
    if (nonEmptyRows === 0 && !full()) lines.push("_Empty sheet._");
  }

  const text = lines.join("\n");
  if (text.length > MAX_TEXT_CHARS) return `${text.slice(0, MAX_TEXT_CHARS)}\n\n…(truncated to 100k characters)`;
  if (!full()) return text;
  const limit = read > MAX_READ_CHARS ? `cells hold more than ${MAX_READ_CHARS.toLocaleString("en-US")} characters, most of them blank` : `sheets have more than ${MAX_ROWS_WALKED.toLocaleString("en-US")} rows`;
  return `${text}\n\n…(the rest of this workbook was not read: its ${limit})`;
}
