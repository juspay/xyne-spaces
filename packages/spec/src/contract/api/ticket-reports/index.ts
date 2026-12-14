import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Ticket reports (/ticket-reports/...): dashboard login and the route ACL. ────────────
// The ticket export as an .xlsx download. Refusals are `{ success: false, error }` (a bad
// request's `error` is the list of zod issues).

/** `/ticket-reports`: ticket exports. */
export const ticketReports = route('/ticket-reports', {
  /** `{ exportId }` of an earlier export, or a new export's request: the .xlsx file. */
  downloadExport: {
    method: 'POST',
    path: '/exports/download',
    // `{ exportId }` or `{ workspaceId, filters }`: checked by the handler (its own 400 with the zod issues).
    body: z.object({
      exportId: z.unknown().optional(),
      workspaceId: z.unknown().optional(),
      filters: z.unknown().optional(),
    }),
    response: z.never(),
    file: true,
  },
});
