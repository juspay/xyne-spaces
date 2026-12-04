import { apiInstance } from '../services/clients/apiClient';
import type { TicketReportDownloadWire } from '@xyne/shared';
import { createTicketReportBlob } from '../utils/ticketReportDownload';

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

function getErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const { error, message } = payload as { error?: unknown; message?: unknown };
  if (typeof error === 'string') return error;
  if (typeof message === 'string') return message;
  if (Array.isArray(error)) {
    const messages = error
      .map(item =>
        item &&
        typeof item === 'object' &&
        typeof (item as { message?: unknown }).message === 'string'
          ? (item as { message: string }).message
          : null,
      )
      .filter((item): item is string => Boolean(item));
    return messages.length > 0 ? messages.join(', ') : null;
  }
  return null;
}

export const ticketReportsApi = {
  downloadExport: async (
    request: TicketExportDownloadRequest,
  ): Promise<{ blob: Blob; fileName: string }> => {
    try {
      // JSON must pass through the transit response interceptor before XLSX serialization.
      const res = await apiInstance.post<TicketReportDownloadWire>('/ticket-reports/exports/data', request);
      return { blob: await createTicketReportBlob(res.data), fileName: res.data.fileName };
    } catch (error) {
      const data = (error as { response?: { data?: unknown } })?.response?.data;
      const message = getErrorMessage(data);
      if (message) throw new Error(message);
      if (data instanceof Blob) {
        try {
          const parsed: unknown = JSON.parse(await data.text());
          const message = getErrorMessage(parsed);
          if (message) throw new Error(message);
        } catch (parseError) {
          if (parseError instanceof Error && parseError.name !== 'SyntaxError') {
            throw parseError;
          }
        }
      }
      throw error;
    }
  },
};
