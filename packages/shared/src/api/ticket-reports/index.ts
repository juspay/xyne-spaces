import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';

// ─── Ticket reports (/ticket-reports/...): dashboard login and the route ACL. ────────────
// The ticket export as an .xlsx download. Refusals are `{ success: false, error }` (a bad
// request's `error` is the list of zod issues).

/** Text remains individually addressable by the transit encryption pipeline. No XLSX/base64. */
export const ticketReportDownloadSchema = z.object({
  fileName: z.string(),
  sheets: z.array(z.object({
    name: unreadableString(),
    range: z.string(),
    cells: z.array(z.object({
      address: z.string().regex(/^[A-Z]+[1-9][0-9]*$/),
      text: unreadableString().optional(),
      value: z.union([z.number(), z.boolean()]).optional(),
      format: z.union([z.string(), z.number()]).optional(),
    })),
  })),
});

export type TicketReportDownload = z.output<typeof ticketReportDownloadSchema>;
export type TicketReportDownloadWire = z.input<typeof ticketReportDownloadSchema>;

/** `/ticket-reports`: ticket exports. */
export const ticketReports = route('/ticket-reports', {
  downloadData: {
    method: 'POST',
    path: '/exports/data',
    body: z.unknown(),
    response: ticketReportDownloadSchema,
  },
  /** `{ exportId }` of an earlier export, or a new export's request: the .xlsx file. */
  downloadExport: {
    method: 'POST',
    path: '/exports/download',
    // Checked by the handler (its own 400 with the zod issues).
    body: z.unknown(),
    response: z.never(),
    file: true,
  },
});
