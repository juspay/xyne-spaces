import type { NextFunction, Request, Response } from 'express';
import { api } from '@xyne/shared';
import { ContractError, controller, file } from '@/framework/api';
import { errorHandler } from '@/middleware/errorHandler';
import { officeConversionLimiter } from '@/middleware/rateLimiters';
import { officeConversionUpload } from '@/middleware/upload';
import { convertToPdf, OfficeConversionError } from '@/services/officeConversionService';
import { logger } from '@/utils/logger';

// ─── Office conversion (/office-conversion): moved from controllers/officeConversionController.ts
// and routes/officeConversion.ts (its rate limit and upload steps) ─────────────────────────

const singleFile = officeConversionUpload.single('file');

/** The `file`, in memory; an upload error (too large, ...) is answered as the app's error handler did. */
const fileUpload = (req: Request, res: Response, next: NextFunction): void => {
  singleFile(req, res, (err?: unknown) => {
    if (err) {
      errorHandler(err as Error, req, res, next);
      return;
    }
    next();
  });
};

/**
 * POST /office-conversion/pdf: stateless office-document-to-PDF conversion. Deliberately not
 * scoped to a collection/attachment/item — every viewer that needs this (KB file viewer, chat
 * attachment gallery, citation previews) already has the raw file bytes client-side (the same
 * `source: File` contract every FileViewer uses), so there's no reason to require a stored
 * resource's ID or duplicate per-context ACL checks for what is purely a transform, not a data
 * access.
 */
export const convertOfficeToPdf = controller(
  api.officeConversion.pdf,
  { rateLimit: officeConversionLimiter, upload: fileUpload },
  async ({ files }, reply) => {
    const upload = files?.[0];
    if (!upload) {
      throw new ContractError(400, { error: 'A file is required', code: 'MISSING_FILE' });
    }

    try {
      const pdfBuffer = await convertToPdf(upload.buffer, upload.originalname);
      reply.header('Content-Type', 'application/pdf');
      reply.header('Content-Length', String(pdfBuffer.length));
      return file(pdfBuffer);
    } catch (error) {
      if (error instanceof OfficeConversionError && error.code === 'SOFFICE_NOT_FOUND') {
        logger.error('[OfficeConversion] LibreOffice not installed on this host', error);
        throw new ContractError(503, {
          error: 'PDF conversion is not available on this server',
          code: 'CONVERTER_UNAVAILABLE',
        });
      }
      if (error instanceof OfficeConversionError && error.code === 'TIMEOUT') {
        throw new ContractError(504, { error: 'Conversion timed out', code: 'TIMEOUT' });
      }
      if (error instanceof OfficeConversionError && error.code === 'UNSUPPORTED_FORMAT') {
        throw new ContractError(415, { error: error.message, code: 'UNSUPPORTED_FORMAT' });
      }
      logger.error('[OfficeConversion] Conversion failed', error);
      throw new ContractError(500, { error: 'Failed to convert file', code: 'CONVERSION_FAILED' });
    }
  },
);
