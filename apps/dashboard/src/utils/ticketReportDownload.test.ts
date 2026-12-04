import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import type { TicketReportDownloadWire } from '@xyne/shared';
import { createTicketReportBlob } from './ticketReportDownload';

function data(text: string): TicketReportDownloadWire {
  return { fileName: 'report.xlsx', sheets: [{ name: 'Board', range: 'A1:B3', cells: [
    { address: 'A1', text: 'Description' },
    { address: 'A2', text },
    { address: 'B2', value: 42 },
    { address: 'B3', value: 45000, format: 'm/d/yy' },
  ] }] };
}

describe('browser report download', () => {
  it('generates readable XLSX text after decryption and preserves number/date cells', async () => {
    const blob = await createTicketReportBlob(data('Hello & goodbye\nSecond paragraph'));
    const workbook = XLSX.read(await blob.arrayBuffer(), { type: 'array', cellNF: true });
    expect((workbook.Sheets.Board.A2 as XLSX.CellObject).v).toBe('Hello & goodbye\nSecond paragraph');
    expect((workbook.Sheets.Board.B2 as XLSX.CellObject).v).toBe(42);
    expect((workbook.Sheets.Board.B3 as XLSX.CellObject).z).toBe('m/d/yy');
    expect(workbook.SheetNames).toEqual(['Board']);
  });

  it.each(['=', '+', '-', '@', '\t', '\r', '\n'])('escapes %j formulas after decryption', async prefix => {
    const blob = await createTicketReportBlob(data(prefix + 'SUM(A1:A2)'));
    const cell = XLSX.read(await blob.arrayBuffer()).Sheets.Board.A2 as XLSX.CellObject;
    expect(cell.v).toBe("'" + prefix + 'SUM(A1:A2)');
    expect(cell.f).toBeUndefined();
  });

  it('limits long cells including the escape prefix', async () => {
    const blob = await createTicketReportBlob(data('='.repeat(40000)));
    expect(String((XLSX.read(await blob.arrayBuffer()).Sheets.Board.A2 as XLSX.CellObject).v)).toHaveLength(32767);
  });

  it('refuses a download if any ciphertext remains', async () => {
    await expect(createTicketReportBlob(data('ENC:v1|tk-1|ciphertext'))).rejects.toThrow('decryption is incomplete');
    await expect(createTicketReportBlob(data('ENC:v1|dek-1|ciphertext'))).rejects.toThrow('decryption is incomplete');
    const payload = data('Readable');
    payload.sheets[0].name = 'ENC:v1|dek-1|ciphertext';
    await expect(createTicketReportBlob(payload)).rejects.toThrow('decryption is incomplete');
  });

  it('preserves empty descriptions, selected columns, and distinct linked-sheet names', async () => {
    const payload = data('');
    payload.sheets.push({ name: 'Board', range: 'A1', cells: [{ address: 'A1', text: 'Linked ticket' }] });
    const blob = await createTicketReportBlob(payload);
    const workbook = XLSX.read(await blob.arrayBuffer());
    expect((workbook.Sheets.Board.A2 as XLSX.CellObject).v).toBe('');
    expect(workbook.Sheets.Board.C1).toBeUndefined();
    expect(workbook.SheetNames).toEqual(['Board', 'Board (2)']);
  });
});
