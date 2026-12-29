import type ExcelJS from "exceljs";
import { openWorkbook } from "../../../attachments/workbook.js";

function stringifyCellValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? "").join("");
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

const MAX_CHARS = 100_000;

function* rowsOf(sheet: ExcelJS.Worksheet): Iterable<ExcelJS.Row> {
  for (let n = 1; n <= sheet.rowCount; n++) {
    const row = sheet.findRow(n);
    if (row) yield row;
  }
}

export async function extractXlsxText(buffer: Buffer, fileName: string): Promise<string> {
  const opened = await openWorkbook(buffer);
  const sheets = "streamed" in opened ? opened.streamed : opened.sheets.map((s) => ({ name: s.name, rows: rowsOf(s) }));

  const lines: string[] = [`## ${fileName}`, "", "_Extracted from Excel workbook._"];
  let chars = 0;
  for await (const { name, rows } of sheets) {
    lines.push("", `### Sheet: ${name}`);
    let nonEmptyRows = 0;
    for await (const row of rows) {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell) => {
        const value = stringifyCellValue(cell.value).trim();
        if (value) cells.push(`${cell.address}: ${value.replace(/\r?\n/g, " ")}`);
      });
      if (cells.length === 0) continue;
      nonEmptyRows++;
      const line = `Row ${row.number}: ${cells.join(" | ")}`;
      lines.push(line);
      chars += line.length;
      // The rest wouldn't be shown.
      if (chars > MAX_CHARS) break;
    }
    if (nonEmptyRows === 0) lines.push("_Empty sheet._");
    if (chars > MAX_CHARS) break;
  }

  const text = lines.join("\n");
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n…(truncated to 100k characters)` : text;
}
