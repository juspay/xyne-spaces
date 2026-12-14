import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Office conversion (/office-conversion): dashboard login. ───────────────────────────────

/** `/office-conversion`: stateless office document (pptx, docx, xlsx...) to PDF conversion. */
export const officeConversion = route('/office-conversion', {
  /** Converts the uploaded office document (multipart `file`) to PDF; answers the PDF bytes. */
  pdf: {
    method: 'POST',
    path: '/pdf',
    /** No text fields: the multipart form carries only the `file`. */
    body: z.object({}),
    response: z.never(),
    file: true,
  },
});
