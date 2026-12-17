import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

// ─── Ticket reports (/ticket-reports/...): dashboard login and the route ACL. ────────────
// The ticket export's sheets, for the dashboard to build the .xlsx file from. Refusals are `{ success: false, error }` (a bad
// request's `error` is the list of zod issues).

const exportCell = z.union([z.string(), z.number(), z.null(), z.object({ date: z.string() })]);

/** `texts`: the text fields' values, encrypted, each with the cell it belongs in (null in `rows`). */
const exportSheet = z.object({
  name: z.string(),
  rows: z.array(z.array(exportCell)),
  texts: z.array(z.object({ row: z.number(), column: z.number(), text: unreadableString() })),
});

/** `/ticket-reports`: ticket exports. */
export const ticketReports = route('/ticket-reports', {
  /** `{ exportId }` of an earlier export, or a new export's request: the file's name and sheets. */
  downloadExport: {
    method: 'POST',
    path: '/exports/download',
    // `{ exportId }` or `{ workspaceId, filters }`: checked by the handler (its own 400 with the zod issues).
    body: z.object({
      exportId: z.unknown().optional(),
      workspaceId: z.unknown().optional(),
      filters: z.unknown().optional(),
    }),
    response: z.object({
      fileName: z.string(),
      sheets: z.array(exportSheet),
    }),
  },
});
