import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AccessType } from '@xyne/shared';
import multer from 'multer';
import { tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { authorize } from '@/middleware/authorize';
import { errorHandler } from '@/middleware/errorHandler';

/**
 * The upload step of WhatsApp staging (api.migration.whatsapp.bulkStage): an export's chat file
 * and media, as the dashboard took them out of the archive. Each is the client's encrypted
 * container under a neutral name (the real names travel encrypted in `names`), so nothing here
 * can be checked by name or type; the temporary files hold only ciphertext.
 */

const migrationAdmin = authorize('TICKET-MIGRATION', AccessType.ADMIN);

/** A WhatsApp export's files are each at most a gigabyte; a container adds a little per chunk. */
const MAX_FILE_BYTES = 1.1 * 1024 * 1024 * 1024;
/** Media files per staging call: the dashboard sends an export's media in batches. */
export const MAX_MEDIA_PER_UPLOAD = 500;

const dest = join(tmpdir(), 'xyne-whatsapp-staging');
mkdirSync(dest, { recursive: true });

const staging = multer({ dest, limits: { fileSize: MAX_FILE_BYTES, files: MAX_MEDIA_PER_UPLOAD + 1 } }).fields([
  { name: 'chat', maxCount: 1 },
  { name: 'media', maxCount: MAX_MEDIA_PER_UPLOAD },
]);

/**
 * TICKET-MIGRATION admin access first, before taking any file (the route's own access check
 * runs again after, unchanged); then the files. A rejected upload is the app's error answer.
 */
export const stagingUpload: RequestHandler = (req: Request, res: Response, next: NextFunction): void => {
  void migrationAdmin(req, res, (authError?: unknown) => {
    if (authError) {
      next(authError);
      return;
    }
    staging(req, res, (uploadError?: unknown) => {
      if (uploadError) {
        errorHandler(uploadError as Error, req, res, next);
        return;
      }
      next();
    });
  });
};

/** The uploaded files of `field`. */
export function uploadedFiles(files: Express.Multer.File[] | undefined, field: string): Express.Multer.File[] {
  return files?.filter(file => file.fieldname === field) ?? [];
}
