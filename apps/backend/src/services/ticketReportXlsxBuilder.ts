import { sanitizeExportText } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import type { Board, Project } from '@prisma/client';
import type { DbChannel, DbTicket, DbUser } from '@/database/db';

export interface TicketExportTicket extends DbTicket {
  board: Board & { project: Project | null };
  project: Project | null;
  channel: DbChannel | null;
  assignee: DbUser | null;
  createdByUser: DbUser | null;
  updatedByUser: DbUser | null;
  tags: { id: string; name: string }[];
  group?: { id: string; name: string } | null;
  customFields: Record<string, string | number | Date | UnreadableString | null | undefined>;
}

export interface TicketExportLink {
  sourceTicketKey: string;
  /** Sealed (Ticket.title): a sealed cell, filled in by the dashboard. */
  sourceTitle: UnreadableString;
  sourceBoardName: string;
  relationshipType: string;
  targetTicketKey: string;
  /** Sealed (Ticket.title): a sealed cell. */
  targetTitle: UnreadableString;
  targetBoardName: string;
  targetProjectName: string;
  targetStatus: string;
  targetAssigneeName: string;
}

export interface TicketExportActivity {
  ticketKey: string;
  /** Sealed (Ticket.title): a sealed cell. */
  ticketTitle: UnreadableString;
  projectName: string;
  boardName: string;
  timestamp: Date;
  actorName: string;
  activityType: string;
  fieldChanged: string;
  oldValue: string;
  newValue: string;
  visibilityResult: string;
}

export interface ExportWorkbookInput {
  exportId: string;
  workspaceName: string;
  projectScope: string;
  generatedAt: Date;
  generatedBy: string;
  filters: Record<string, unknown>;
  includeLinks: boolean;
  includeActivity: boolean;
  ticketsByBoard: Map<string, { board: TicketExportTicket['board']; tickets: TicketExportTicket[] }>;
  links: TicketExportLink[];
  linkedTicketsByBoard?: Map<string, { board: TicketExportTicket['board']; tickets: TicketExportTicket[] }>;
  activities: TicketExportActivity[];
  columnsByBoard?: Record<string, string[]>;
}

export const STANDARD_TICKET_REPORT_COLUMNS = [
  { key: 'ticketKey', label: 'Ticket Key' },
  { key: 'title', label: 'Title' },
  { key: 'workspace', label: 'Workspace' },
  { key: 'project', label: 'Project' },
  { key: 'board', label: 'Board' },
  { key: 'channel', label: 'Channel' },
  { key: 'status', label: 'Status' },
  { key: 'stage', label: 'Stage' },
  { key: 'priority', label: 'Priority' },
  { key: 'archived', label: 'Archived' },
  { key: 'createdBy', label: 'Created By' },
  { key: 'assignedTo', label: 'Assigned To' },
  { key: 'updatedBy', label: 'Updated By' },
  { key: 'group', label: 'Group' },
  { key: 'createdAt', label: 'Created At' },
  { key: 'updatedAt', label: 'Updated At' },
  { key: 'eta', label: 'ETA' },
  { key: 'closedAt', label: 'Closed At' },
  { key: 'tags', label: 'Tags' },
] as const;

type TicketReportCell = string | number | null | { date: string };

/** `texts`: the text fields' values, sealed, each with the cell the dashboard puts it in. */
export type TicketReportSheet = {
  name: string;
  rows: TicketReportCell[][];
  texts: { row: number; column: number; text: UnreadableString }[];
};

function toCell(value: unknown): TicketReportCell {
  if (value === null || value === undefined || value instanceof UnreadableString) return null;
  if (value instanceof Date) return { date: value.toISOString() };
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return sanitizeExportText(String(value));
}

function sealedCells(rows: unknown[][]): TicketReportSheet['texts'] {
  return rows.flatMap((values, row) =>
    values.flatMap((text, column) => (text instanceof UnreadableString ? [{ row, column, text }] : [])),
  );
}

export class TicketReportXlsxBuilder {
  buildSheets(input: ExportWorkbookInput): TicketReportSheet[] {
    const sheets: TicketReportSheet[] = [];
    const usedSheetNames = new Set<string>();

    const summaryWs = this.buildSummarySheet(input);
    this.appendSheet(sheets, summaryWs, 'Summary', usedSheetNames);

    for (const [, { board, tickets }] of input.ticketsByBoard) {
      const ws = this.buildBoardSheet(
        input.workspaceName,
        board,
        tickets,
        input.columnsByBoard?.[board.id],
      );
      this.appendSheet(
        sheets,
        ws,
        board.name || 'Untitled Board',
        usedSheetNames,
      );
    }

    if (input.includeLinks) {
      const linksWs = this.buildLinksSheet(input.links);
      this.appendSheet(sheets, linksWs, 'Ticket Links', usedSheetNames);
    }

    if (input.linkedTicketsByBoard) {
      for (const [, { board, tickets }] of input.linkedTicketsByBoard) {
        const ws = this.buildBoardSheet(
          input.workspaceName,
          board,
          tickets,
          input.columnsByBoard?.[board.id],
        );
        this.appendSheet(
          sheets,
          ws,
          `Linked - ${board.name || 'Untitled Board'}`,
          usedSheetNames,
        );
      }
    }

    if (input.includeActivity) {
      const activityWs = this.buildActivitySheet(input.activities);
      this.appendSheet(sheets, activityWs, 'Activity', usedSheetNames);
    }

    return sheets;
  }

  private buildSummarySheet(input: ExportWorkbookInput): unknown[][] {
    const rows: (string | number | Date | null)[][] = [
      ['Workspace', input.workspaceName],
      ['Project', input.projectScope],
      ['Generated at', input.generatedAt],
      ['Generated by', input.generatedBy],
      [
        'Board names',
        [
          ...new Set(
            Array.from(input.ticketsByBoard.values()).map(entry => entry.board.name),
          ),
        ].join(', '),
      ],
      ['Total tickets', Array.from(input.ticketsByBoard.values()).reduce((sum, b) => sum + b.tickets.length, 0)],
    ];
    return rows;
  }

  private buildBoardSheet(
    workspaceName: string,
    board: TicketExportTicket['board'],
    tickets: TicketExportTicket[],
    selectedColumnKeys?: string[],
  ): unknown[][] {
    const customFieldKeys = new Set<string>();
    for (const t of tickets) {
      Object.keys(t.customFields).forEach(k => customFieldKeys.add(k));
    }
    selectedColumnKeys
      ?.filter(key => key.startsWith('custom:'))
      .forEach(key => customFieldKeys.add(key.substring('custom:'.length)));
    const standardColumns = [
      { key: 'ticketKey', label: 'Ticket Key', value: (t: TicketExportTicket): unknown => t.xyneId },
      { key: 'title', label: 'Title', value: (t: TicketExportTicket): unknown => t.title },
      { key: 'workspace', label: 'Workspace', value: (): unknown => workspaceName },
      { key: 'project', label: 'Project', value: (t: TicketExportTicket): unknown => t.project?.name ?? board.project?.name ?? null },
      { key: 'board', label: 'Board', value: (): unknown => board.name },
      { key: 'channel', label: 'Channel', value: (t: TicketExportTicket): unknown => t.channel?.name ?? null },
      { key: 'status', label: 'Status', value: (t: TicketExportTicket): unknown => t.statusV2 ?? t.status },
      { key: 'stage', label: 'Stage', value: (t: TicketExportTicket): unknown => t.stageName },
      { key: 'priority', label: 'Priority', value: (t: TicketExportTicket): unknown => t.priority },
      { key: 'archived', label: 'Archived', value: (t: TicketExportTicket): unknown => t.isArchived ? 'Yes' : 'No' },
      { key: 'createdBy', label: 'Created By', value: (t: TicketExportTicket): unknown => t.createdByUser?.name ?? t.createdByUser?.email ?? null },
      { key: 'assignedTo', label: 'Assigned To', value: (t: TicketExportTicket): unknown => t.assignee?.name ?? t.assignee?.email ?? null },
      { key: 'updatedBy', label: 'Updated By', value: (t: TicketExportTicket): unknown => t.updatedByUser?.name ?? t.updatedByUser?.email ?? null },
      { key: 'group', label: 'Group', value: (t: TicketExportTicket): unknown => t.group?.name ?? null },
      { key: 'createdAt', label: 'Created At', value: (t: TicketExportTicket): unknown => t.createdAt },
      { key: 'updatedAt', label: 'Updated At', value: (t: TicketExportTicket): unknown => t.updatedAt },
      { key: 'eta', label: 'ETA', value: (t: TicketExportTicket): unknown => t.eta },
      { key: 'closedAt', label: 'Closed At', value: (t: TicketExportTicket): unknown => t.closedAt },
      { key: 'tags', label: 'Tags', value: (t: TicketExportTicket): unknown => t.tags.map(tag => tag.name).join(', ') },
    ];
    const customColumns = Array.from(customFieldKeys).map(fieldName => ({
      key: `custom:${fieldName}`,
      label: fieldName,
      value: (ticket: TicketExportTicket): unknown => ticket.customFields[fieldName] ?? null,
    }));
    const selected = selectedColumnKeys ? new Set(selectedColumnKeys) : null;
    let columns = [...standardColumns, ...customColumns].filter(
      column => !selected || selected.has(column.key),
    );
    if (columns.length === 0) {
      columns = standardColumns.filter(column => column.key === 'ticketKey');
    }
    const headers = columns.map(column => column.label);

    const rows = tickets.map(t => columns.map(column => column.value(t)));

    return [headers, ...rows];
  }

  private buildLinksSheet(links: TicketExportLink[]): unknown[][] {
    const headers = [
      'Source Ticket Key',
      'Source Ticket Title',
      'Source Board',
      'Relationship Type',
      'Target Ticket Key',
      'Target Ticket Title',
      'Target Board',
      'Target Project',
      'Target Status',
      'Target Assignee',
    ];
    const rows = links.map(l => [
      l.sourceTicketKey,
      l.sourceTitle,
      l.sourceBoardName,
      l.relationshipType,
      l.targetTicketKey,
      l.targetTitle,
      l.targetBoardName,
      l.targetProjectName,
      l.targetStatus,
      l.targetAssigneeName,
    ]);
    return [headers, ...rows];
  }

  private buildActivitySheet(activities: TicketExportActivity[]): unknown[][] {
    const headers = [
      'Ticket Key',
      'Ticket Title',
      'Project',
      'Board',
      'Activity Timestamp',
      'Actor',
      'Activity Type',
      'Field Changed',
      'Old Value',
      'New Value',
      'Visibility Result',
    ];
    const rows = activities.map(a => [
      a.ticketKey,
      a.ticketTitle,
      a.projectName,
      a.boardName,
      a.timestamp,
      a.actorName,
      a.activityType,
      a.fieldChanged,
      a.oldValue,
      a.newValue,
      a.visibilityResult,
    ]);
    return [headers, ...rows];
  }

  private appendSheet(
    sheets: TicketReportSheet[],
    rows: unknown[][],
    requestedName: string,
    usedNames: Set<string>,
  ): void {
    const base = this.safeSheetName(requestedName);
    let name = base;
    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      const marker = ` (${suffix})`;
      name = `${base.substring(0, 31 - marker.length)}${marker}`;
      suffix += 1;
    }
    usedNames.add(name.toLowerCase());
    sheets.push({ name, rows: rows.map(row => row.map(toCell)), texts: sealedCells(rows) });
  }

  private safeSheetName(name: string): string {
    const sanitized = name.replace(/[*\\/[\]:?]/g, '-').substring(0, 31);
    return sanitized || 'Sheet';
  }
}

export const ticketReportXlsxBuilder = new TicketReportXlsxBuilder();
