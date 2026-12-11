// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
// import multer from 'multer';
// import { tmpdir } from 'os';
// import { mkdirSync } from 'fs';
// import { join } from 'path';
// import type { Request, RequestHandler } from 'express';
//
// /**
//  * Multipart upload handling for the WhatsApp migration handlers (WhatsAppMigrationController in
//  * @/controllers/whatsappMigrationController). The HTTP routes that used it (/api/migration/whatsapp/*,
//  * behind authMiddleware.authenticate + inWorkspaceRoute + authorize('TICKET-MIGRATION', AccessType.ADMIN))
//  * were removed; kept so the handlers can be re-exposed as typed routes.
//  */
//
// const uploadDir = join(tmpdir(), 'xyne-whatsapp-imports');
// mkdirSync(uploadDir, { recursive: true });
//
// export const whatsappMigrationUpload = multer({
//   dest: uploadDir,
//   fileFilter: (_req: Request, file, cb) => {
//     const fileName = file.originalname.toLowerCase();
//     if (file.fieldname === 'archive') {
//       const isZip =
//         fileName.endsWith('.zip') ||
//         file.mimetype === 'application/zip' ||
//         file.mimetype === 'application/x-zip-compressed';
//       if (!isZip) {
//         cb(new Error('archive must be a .zip file'));
//         return;
//       }
//       cb(null, true);
//       return;
//     }
//
//     if (file.fieldname === 'mappingFile') {
//       const isAllowedText =
//         fileName.endsWith('.csv') ||
//         fileName.endsWith('.txt') ||
//         file.mimetype === 'text/csv' ||
//         file.mimetype === 'text/plain' ||
//         file.mimetype === 'application/vnd.ms-excel';
//       if (!isAllowedText) {
//         cb(new Error('mappingFile must be a .csv or .txt file'));
//         return;
//       }
//       cb(null, true);
//       return;
//     }
//
//     cb(new Error(`Unexpected file field: ${file.fieldname}`));
//   },
//   limits: {
//     fileSize: 1024 * 1024 * 1024,
//     files: 2,
//   },
// });
//
// /** Multipart fields the preview/execute handlers read (one .zip archive + an optional mapping file). */
// export const whatsappMigrationUploadFields: RequestHandler = whatsappMigrationUpload.fields([
//   { name: 'archive', maxCount: 1 },
//   { name: 'mappingFile', maxCount: 1 },
// ]);
