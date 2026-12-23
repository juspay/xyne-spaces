// Disabled: office conversion (LibreOffice) is in no image; encrypted preview returns with its own sandboxed converter.
// import { route } from '../../../core/api-route.js';
// import { z } from 'zod';
// import { unreadableFile } from '../../../core/unreadable-file.js';

// // ─── Office conversion (/office-conversion): dashboard login. ───────────────────────────────

// /** `/office-conversion`: stateless office document (pptx, docx, xlsx...) to PDF conversion. */
// export const officeConversion = route('/office-conversion', {
//   /** Converts the uploaded office document (multipart `file`) to PDF; answers the PDF bytes. */
//   pdf: {
//     method: 'POST',
//     path: '/pdf',
//     /** The multipart form carries only the `file`; the backend never reads it (the transformer converts it). */
//     body: z.object({ file: unreadableFile() }),
//     response: z.never(),
//     file: true,
//   },
// });
