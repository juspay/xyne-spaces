import type { TicketReportDownloadWire } from '@xyne/shared';

function readableText(value: string): string {
  // Never generate a misleading download if encryption is not ready or a field failed decryption.
  if (value.includes('ENC:v1|')) throw new Error('Report decryption is incomplete. Reload and try again.');
  return value;
}

function spreadsheetText(value: string): string {
  const text = readableText(value).slice(0, 32766);
  return /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
}

/** Runs only after the API client's response interceptor has decrypted individual text fields. */
export async function createTicketReportBlob(data: TicketReportDownloadWire): Promise<Blob> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  for (const sheet of data.sheets) {
    const worksheet: import('xlsx').WorkSheet = {};
    worksheet['!ref'] = sheet.range;
    for (const cell of sheet.cells) {
      if (cell.text !== undefined) worksheet[cell.address] = { t: 's', v: spreadsheetText(cell.text) };
      else if (typeof cell.value === 'number') worksheet[cell.address] = { t: 'n', v: cell.value, z: cell.format };
      else if (typeof cell.value === 'boolean') worksheet[cell.address] = { t: 'b', v: cell.value };
    }
    const base = readableText(sheet.name).replace(/[*\\/[\]:?]/g, '-').slice(0, 31) || 'Sheet';
    let name = base;
    for (let index = 2; usedNames.has(name.toLowerCase()); index++) {
      const suffix = ` (${index})`;
      name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    }
    usedNames.add(name.toLowerCase());
    XLSX.utils.book_append_sheet(workbook, worksheet, name);
  }
  return new Blob([XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
