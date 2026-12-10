// DISABLED: route removed (/api/migration, /migrate/api/migration); kept for reference. Re-enable by uncommenting.
export {};
// import multer from 'multer';
// import { tmpdir } from 'os';
// import { mkdirSync } from 'fs';
// import { join } from 'path';
// import type { Request, RequestHandler } from 'express';
//
// /**
//  * Multipart upload handling for the WhatsApp bulk migration handlers (WhatsAppBulkMigrationController in
//  * @/controllers/whatsappBulkMigrationController). The HTTP routes that used it (/api/migration/whatsapp/bulk/*,
//  * behind authMiddleware.authenticate + inWorkspaceRoute + authorize('TICKET-MIGRATION', AccessType.ADMIN))
//  * were removed; kept so the handlers can be re-exposed as typed routes.
//  */
//
// const uploadDir = join(tmpdir(), 'xyne-whatsapp-bulk-imports');
// mkdirSync(uploadDir, { recursive: true });
//
// export const whatsappBulkMigrationUpload = multer({
//   dest: uploadDir,
//   fileFilter: (_req: Request, file, cb) => {
//     const fileName = file.originalname.toLowerCase();
//     if (file.fieldname === 'archives') {
//       const isZip =
//         fileName.endsWith('.zip') ||
//         file.mimetype === 'application/zip' ||
//         file.mimetype === 'application/x-zip-compressed';
//       if (!isZip) {
//         cb(new Error('archives must be .zip files'));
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
//     files: 201,
//   },
// });
//
// /** Multipart fields for POST /stage (up to 200 .zip archives). */
// export const whatsappBulkStageUploadFields: RequestHandler = whatsappBulkMigrationUpload.fields([{ name: 'archives', maxCount: 200 }]);
//
// /** Multipart fields for POST /preview and POST /start (one mapping file). */
// export const whatsappBulkMappingUploadFields: RequestHandler = whatsappBulkMigrationUpload.fields([{ name: 'mappingFile', maxCount: 1 }]);
