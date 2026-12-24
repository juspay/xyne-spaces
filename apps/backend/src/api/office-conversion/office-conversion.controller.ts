// Disabled: office conversion (LibreOffice) is in no image; encrypted preview returns with its own sandboxed converter.
// import { Readable } from 'node:stream';
// import type { NextFunction, Request, Response } from 'express';
// import { api } from '@xyne/spec';
// import { ContractError, controller, file } from '@/framework/api';
// import { currentWorkspaceId } from '@/database/tenant/context';
// import { errorHandler } from '@/middleware/errorHandler';
// import { clientFileCaller } from '@/middleware/clientFileEncryption';
// import { officeConversionLimiter } from '@/middleware/rateLimiters';
// import { officeConversionUpload } from '@/middleware/upload';
// import { transformFile } from '@/services/encryption/fileTransform';
// import { convertToPdf, OfficeConversionError } from '@/services/officeConversionService';
// import { logger } from '@/utils/logger';

// // ─── Office conversion (/office-conversion): moved from controllers/officeConversionController.ts
// // and routes/officeConversion.ts (its rate limit and upload steps) ─────────────────────────

// const singleFile = officeConversionUpload.single('file');

// /** The `file`, in memory; an upload error (too large, ...) is answered as the app's error handler did. */
// const fileUpload = (req: Request, res: Response, next: NextFunction): void => {
//   singleFile(req, res, (err?: unknown) => {
//     if (err) {
//       errorHandler(err as Error, req, res, next);
//       return;
//     }
//     next();
//   });
// };

// /**
//  * POST /office-conversion/pdf: stateless office-document-to-PDF conversion. Deliberately not
//  * scoped to a collection/attachment/item — every viewer that needs this (KB file viewer, chat
//  * attachment gallery, citation previews) already has the raw file bytes client-side (the same
//  * `source: File` contract every FileViewer uses), so there's no reason to require a stored
//  * resource's ID or duplicate per-context ACL checks for what is purely a transform, not a data
//  * access.
//  */
// export const convertOfficeToPdf = controller(
//   api.officeConversion.pdf,
//   { rateLimit: officeConversionLimiter, upload: fileUpload },
//   async ({ files }, reply) => {
//     const upload = files?.[0];
//     if (!upload) {
//       throw new ContractError(400, { error: 'A file is required', code: 'MISSING_FILE' });
//     }

//     // An encrypted upload: the encryption service opens the client's container, converts it in the
//     // transformer and answers a container for the client; the backend never reads the document.
//     const caller = clientFileCaller();
//     if (caller) {
//       const workspaceId = currentWorkspaceId();
//       if (!workspaceId) throw new ContractError(400, { error: 'A workspace is required', code: 'MISSING_WORKSPACE' });
//       try {
//         const answer = await transformFile({
//           workspaceId,
//           transform: 'officePdf',
//           inputs: { filename: upload.originalname },
//           source: 'transit',
//           output: 'file',
//           caller,
//           container: Readable.from([upload.buffer]),
//         });
//         if (!('file' in answer)) throw new Error('officePdf answered no file');
//         reply.header('Content-Type', 'application/octet-stream');
//         reply.header('x-file-encryption', 'XEF1');
//         return file(answer.file);
//       } catch (error) {
//         if (error instanceof Error && error.message.includes('ENC_TRANSFORM_REJECTED')) {
//           throw new ContractError(415, { error: 'Not a Word, PowerPoint or Excel document', code: 'UNSUPPORTED_FORMAT' });
//         }
//         logger.error('[OfficeConversion] Encrypted conversion failed', error);
//         throw new ContractError(500, { error: 'Failed to convert file', code: 'CONVERSION_FAILED' });
//       }
//     }

//     try {
//       const pdfBuffer = await convertToPdf(upload.buffer, upload.originalname);
//       reply.header('Content-Type', 'application/pdf');
//       reply.header('Content-Length', String(pdfBuffer.length));
//       return file(pdfBuffer);
//     } catch (error) {
//       if (error instanceof OfficeConversionError && error.code === 'SOFFICE_NOT_FOUND') {
//         logger.error('[OfficeConversion] LibreOffice not installed on this host', error);
//         throw new ContractError(503, {
//           error: 'PDF conversion is not available on this server',
//           code: 'CONVERTER_UNAVAILABLE',
//         });
//       }
//       if (error instanceof OfficeConversionError && error.code === 'TIMEOUT') {
//         throw new ContractError(504, { error: 'Conversion timed out', code: 'TIMEOUT' });
//       }
//       if (error instanceof OfficeConversionError && error.code === 'UNSUPPORTED_FORMAT') {
//         throw new ContractError(415, { error: error.message, code: 'UNSUPPORTED_FORMAT' });
//       }
//       logger.error('[OfficeConversion] Conversion failed', error);
//       throw new ContractError(500, { error: 'Failed to convert file', code: 'CONVERSION_FAILED' });
//     }
//   },
// );
