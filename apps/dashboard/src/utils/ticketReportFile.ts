import { exportTextValue, sanitizeExportText, stripDlpTokens } from '@xyne/shared';

type TicketReportCell = string | number | null | { date: string };

export interface TicketReportSheet {
  name: string;
  rows: TicketReportCell[][];
  /** The text fields' values, each with its cell. */
  texts: { row: number; column: number; text: string }[];
}

function sheetCells({ rows, texts }: TicketReportSheet): (string | number | Date | null)[][] {
  const cells = rows.map(row =>
    row.map(cell =>
      cell !== null && typeof cell === 'object'
        ? new Date(cell.date)
        : typeof cell === 'string'
          ? stripDlpTokens(cell)
          : cell,
    ),
  );
  for (const { row, column, text } of texts) {
    const value = exportTextValue(text);
    const line = cells[row];
    // A hidden value is exported as its placeholder (`[PHONE]`), never as the token string.
    if (line && value !== null) line[column] = sanitizeExportText(stripDlpTokens(value));
  }
  return cells;
}

/** Built here: the text fields are encrypted until they reach the browser. */
export async function buildTicketReportFile(
  sheets: readonly TicketReportSheet[],
): Promise<ArrayBuffer> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const worksheet = XLSX.utils.aoa_to_sheet(sheetCells(sheet), { UTC: true });
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name);
  }
  return XLSX.write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
}
