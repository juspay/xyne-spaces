import { UnreadableString, ticketExportDescriptionTemplate, type TicketReportDownload } from '@xyne/shared';
import * as XLSX from 'xlsx';
import { composeBatch } from '@/services/encryption/compose';
import type { DescriptionCell } from '@/services/ticketReportXlsxBuilder';

/** Keep every description sealed until the browser builds the XLSX after transit decryption. */
export async function buildTicketReportDownload(
  workbook: XLSX.WorkBook,
  descriptions: DescriptionCell[],
  workspaceId: string,
  fileName: string,
): Promise<TicketReportDownload> {
  const uniqueTickets = [...new Map(descriptions.map(({ ticket }) => [ticket.id, ticket])).values()];
  const results = await composeBatch(uniqueTickets.map(ticket => ({
    template: ticketExportDescriptionTemplate,
    inputs: { description: ticket.description instanceof UnreadableString
      ? ticket.description
      : UnreadableString.make(ticket.description ?? '') },
  })), { workspaceId });
  const byTicket = new Map(uniqueTickets.map((ticket, index) => {
    const result = results[index];
    if (!result || result.unchanged) throw new Error('Description compose returned no value');
    return [ticket.id, result.value] as const;
  }));
  const overrides = new Map<XLSX.WorkSheet, Map<string, UnreadableString>>();
  for (const { worksheet, address, ticket } of descriptions) {
    const cells = overrides.get(worksheet) ?? new Map();
    cells.set(address, byTicket.get(ticket.id)!);
    overrides.set(worksheet, cells);
  }
  return {
    fileName,
    sheets: workbook.SheetNames.map(name => {
      const worksheet = workbook.Sheets[name];
      const cells: TicketReportDownload['sheets'][number]['cells'] = [];
      const addresses = new Set([...Object.keys(worksheet), ...(overrides.get(worksheet)?.keys() ?? [])]);
      for (const address of addresses) {
        if (address.startsWith('!')) continue;
        const description = overrides.get(worksheet)?.get(address);
        const cell = worksheet[address] as XLSX.CellObject | undefined;
        if (description) cells.push({ address, text: description });
        else if (cell?.t === 's') cells.push({ address, text: UnreadableString.make(String(cell.v)), format: cell.z });
        else if (cell?.t === 'n' || cell?.t === 'b') cells.push({ address, value: cell.v as number | boolean, format: cell.z });
      }
      const range = XLSX.utils.decode_range(worksheet['!ref'] ?? 'A1');
      for (const { address } of cells) {
        const point = XLSX.utils.decode_cell(address);
        range.e.r = Math.max(range.e.r, point.r);
        range.e.c = Math.max(range.e.c, point.c);
      }
      return { name: UnreadableString.make(name), range: XLSX.utils.encode_range(range), cells };
    }),
  };
}
