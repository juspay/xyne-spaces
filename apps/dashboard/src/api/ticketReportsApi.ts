import { apiInstance } from '../services/clients/apiClient';
import { buildTicketReportFile, type TicketReportSheet } from '../utils/ticketReportFile';

export type TicketExportStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'READY'
  | 'EXPIRED'
  | 'FAILED'
  | 'CANCELED';

export interface TicketExportFilters {
  projectId?: string;
  sourceChannelId?: string;
  boardIds?: string[];
  dateRange?: { from?: string; to?: string };
  statuses?: string[];
  priorities?: string[];
  assignees?: string[];
  tags?: string[];
  includeArchived?: boolean;
  includeLinkedTickets?: boolean;
  includeLinkedTicketDetails?: boolean;
  includeActivity?: boolean;
  timezone?: string;
  columnsByBoard?: Record<string, string[]>;
}

type TicketExportDownloadRequest =
  | { exportId: string }
  | { workspaceId: string; filters: TicketExportFilters };

export const ticketReportsApi = {
  downloadExport: async (
    request: TicketExportDownloadRequest,
  ): Promise<{ blob: Blob; fileName: string }> => {
    const { data } = await apiInstance.post<{ fileName: string; sheets: TicketReportSheet[] }>(
      '/ticket-reports/exports/download',
      request,
    );
    const file = await buildTicketReportFile(data.sheets);
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return { blob: new Blob([file], { type }), fileName: data.fileName };
  },
};
