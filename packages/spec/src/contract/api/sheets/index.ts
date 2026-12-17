import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

// ─── Sheets (/sheets/...): dashboard login. A sheet is a `canvases` row with docType Sheet. ──

/** `/sheets`. Key order is the mount order. */
export const sheets = route('/sheets', {
  /**
   * Opens a sheet's socket (`create`: create it when missing): the Y-Sweet `ticket` for the
   * sheet's doc (`docId`, the sheet id), and `sheetContentKey` transit-encrypted to the session.
   */
  open: {
    method: 'POST',
    path: '/open',
    // `title` is encrypted: canvases.title is encrypted at rest.
    body: z.object({
      sheetId: z.string(),
      create: z.boolean().optional(),
      title: unreadableString().optional(),
      channelId: z.string().optional(),
      projectId: z.string().optional(),
      folderId: z.string().optional(),
    }),
    sourceToDerived: { title: {} },
    response: z.object({
      url: z.string(),
      docId: z.string(),
      authorization: z.string().optional(),
      ticket: z.string().optional(),
      sheetContentKey: z.string(),
    }),
  },
});
