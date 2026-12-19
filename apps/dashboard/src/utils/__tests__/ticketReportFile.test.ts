import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { buildTicketReportFile, type TicketReportSheet } from '../ticketReportFile';

const build = async (sheets: TicketReportSheet[]): Promise<XLSX.WorkBook> =>
  XLSX.read(await buildTicketReportFile(sheets), { type: 'array' });

const textCell = async (text: string): Promise<unknown> =>
  (
    (await build([{ name: 'S', rows: [[null, 'end']], texts: [{ row: 0, column: 0, text }] }]))
      .Sheets['S']?.['A1'] as { v?: unknown }
  )?.v;

describe('buildTicketReportFile', () => {
  it('keeps the sheets, their names and plain cells', async () => {
    const workbook = await build([
      { name: 'Summary', rows: [['Total tickets', 2]], texts: [] },
      { name: 'Board', rows: [['Ticket Key'], ['A-1']], texts: [] },
    ]);
    expect(workbook.SheetNames).toEqual(['Summary', 'Board']);
    expect(XLSX.utils.sheet_to_json(workbook.Sheets['Summary']!, { header: 1 })).toEqual([
      ['Total tickets', 2],
    ]);
  });

  it.each([
    ['plain text', 'Refund', 'Refund'],
    ['a formula', '=1+1', "'=1+1"],
    ['a list', '["Auto","Cab"]', 'Auto, Cab'],
    ['a database id', 'cmtstpr2str00000000000001', 'Unavailable'],
    ['empty text', '', undefined],
  ])('writes a text field holding %s', async (_name, text, shown) => {
    expect(await textCell(text)).toBe(shown);
  });

  it('writes a date in UTC, whatever the time zone of the browser', async () => {
    const workbook = await build([
      { name: 'S', rows: [[{ date: '2026-12-17T18:30:00.000Z' }]], texts: [] },
    ]);
    expect((workbook.Sheets['S']?.['A1'] as XLSX.CellObject).v).toBeCloseTo(46373.770833, 5);
  });
});
