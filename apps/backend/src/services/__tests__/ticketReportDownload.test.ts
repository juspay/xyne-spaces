import * as XLSX from 'xlsx';
import { UnreadableString } from '@xyne/shared';
import { buildTicketReportDownload } from '../ticketReportDownload';
import { composeBatch } from '../encryption/compose';
import { TicketReportXlsxBuilder, type ExportWorkbookInput, type DescriptionCell, type TicketExportTicket } from '../ticketReportXlsxBuilder';

jest.mock('@xyne/shared', () => ({
  UnreadableString: class {
    static make(_value: string) { return new this(); }
    toString() { throw new Error('Opaque description must not be inspected'); }
  },
  ticketExportDescriptionTemplate: { name: 'ticketExportDescription' },
  isCiphertextValue: (value: unknown) => typeof value === 'string' && value.startsWith('ENC:v1|'),
}));
jest.mock('../encryption/compose', () => ({ composeBatch: jest.fn() }));
const compose = jest.mocked(composeBatch);

function fixture() {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet([['Description', 'Count'], [null, 5]]);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Board');
  const opaque = UnreadableString.make('ENC:v1|storage|opaque');
  const ticket = { id: 'ticket-1', description: opaque } as TicketExportTicket;
  return { workbook, opaque, slots: [{ worksheet, address: 'A2', ticket }] satisfies DescriptionCell[] };
}

describe('opaque report download processing', () => {
  beforeEach(() => jest.clearAllMocks());

  it('composes opaque descriptions without reading them and returns individually sealed cells', async () => {
    const { workbook, opaque, slots } = fixture();
    const sealed = UnreadableString.make('ENC:v1|storage|composed');
    compose.mockResolvedValue([{ unchanged: false, value: sealed }]);
    const result = await buildTicketReportDownload(workbook, slots, 'workspace-1', 'report.xlsx');
    expect(compose).toHaveBeenCalledWith([
      { template: { name: 'ticketExportDescription' }, inputs: { description: opaque } },
    ], { workspaceId: 'workspace-1' });
    expect(result.sheets[0].cells.find(cell => cell.address === 'A2')?.text).toBe(sealed);
    expect(result.sheets[0].cells.find(cell => cell.address === 'B2')?.value).toBe(5);
    expect(result.sheets[0].name).toBeInstanceOf(UnreadableString);
    expect('buffer' in result).toBe(false);
  });

  it('composes a ticket once when included in both primary and linked sheets', async () => {
    const { workbook, slots } = fixture();
    const linked = XLSX.utils.aoa_to_sheet([['Description']]);
    XLSX.utils.book_append_sheet(workbook, linked, 'Linked');
    slots.push({ ...slots[0], worksheet: linked });
    compose.mockResolvedValue([{ unchanged: false, value: UnreadableString.make('opaque') }]);
    const result = await buildTicketReportDownload(workbook, slots, 'workspace-1', 'report.xlsx');
    expect(compose.mock.calls[0][0]).toHaveLength(1);
    expect(result.sheets[1].range).toBe('A1:A2');
    expect(result.sheets[1].cells.find(cell => cell.address === 'A2')?.text).toBe(result.sheets[0].cells.find(cell => cell.address === 'A2')?.text);
  });

  it('propagates encryption-service failures instead of producing a partial report', async () => {
    const { workbook, slots } = fixture();
    compose.mockRejectedValue(new Error('compose unavailable'));
    await expect(buildTicketReportDownload(workbook, slots, 'workspace-1', 'report.xlsx')).rejects.toThrow('compose unavailable');
  });
});


describe('description cell layout', () => {
  function input(): ExportWorkbookInput {
    const board = { id: 'board-1', name: 'Board', project: null } as TicketExportTicket['board'];
    const ticket = { id: 'ticket-1', description: UnreadableString.make('opaque'), customFields: {}, tags: [] } as unknown as TicketExportTicket;
    return {
      exportId: 'export-1', workspaceName: 'Workspace', projectScope: 'All', generatedAt: new Date(), generatedBy: 'Member',
      filters: {}, includeLinks: false, includeActivity: false, links: [], activities: [],
      ticketsByBoard: new Map([[board.id, { board, tickets: [ticket] }]]),
      linkedTicketsByBoard: new Map([[board.id, { board, tickets: [ticket] }]]),
      columnsByBoard: { [board.id]: ['description'] },
    };
  }

  it('collects selected description cells in primary and linked sheets without inspecting opaque values', () => {
    const slots: DescriptionCell[] = [];
    const workbook = new TicketReportXlsxBuilder().buildWorkbook(input(), slots);
    expect(slots).toHaveLength(2);
    expect(slots.map(slot => slot.address)).toEqual(['A2', 'A2']);
    expect(workbook.Sheets.Board.A1.v).toBe('Description');
    expect(workbook.Sheets.Board.A2).toBeUndefined();
  });

  it('does not compose unselected descriptions', () => {
    const payload = input();
    payload.columnsByBoard = { 'board-1': ['title'] };
    const slots: DescriptionCell[] = [];
    new TicketReportXlsxBuilder().buildWorkbook(payload, slots);
    expect(slots).toHaveLength(0);
  });

  it('refuses opaque descriptions through the legacy binary path', () => {
    expect(() => new TicketReportXlsxBuilder().buildWorkbook(input())).toThrow('structured delivery');
  });
});
