import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AccessType } from '@xyne/shared';
import multer from 'multer';
import { tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { authorize } from '@/middleware/authorize';
import { errorHandler } from '@/middleware/errorHandler';

/**
 * The upload steps of the WhatsApp migration routes (api.migration.whatsapp): the chat archives
 * and name → email mapping files, stored in temporary folders, as the Express routes took them.
 * The files stay plaintext (`/migration/*` is on PLAINTEXT_FILE_ROUTES): the backend parses them.
 */

const migrationAdmin = authorize('TICKET-MIGRATION', AccessType.ADMIN);

const isZip = (file: Express.Multer.File): boolean => {
  const fileName = file.originalname.toLowerCase();
  return fileName.endsWith('.zip') || file.mimetype === 'application/zip' || file.mimetype === 'application/x-zip-compressed';
};

const isMappingText = (file: Express.Multer.File): boolean => {
  const fileName = file.originalname.toLowerCase();
  return (
    fileName.endsWith('.csv') ||
    fileName.endsWith('.txt') ||
    file.mimetype === 'text/csv' ||
    file.mimetype === 'text/plain' ||
    file.mimetype === 'application/vnd.ms-excel'
  );
};

/** Multer storing into `folder` under the OS temp folder: archives (`archiveField`) and a mapping file. */
function multerFor(folder: string, archiveField: string, archiveError: string, maxFiles: number): multer.Multer {
  const dest = join(tmpdir(), folder);
  mkdirSync(dest, { recursive: true });
  return multer({
    dest,
    fileFilter: (_req, file, cb) => {
      if (file.fieldname === archiveField) {
        if (!isZip(file)) {
          cb(new Error(archiveError));
          return;
        }
        cb(null, true);
        return;
      }
      if (file.fieldname === 'mappingFile') {
        if (!isMappingText(file)) {
          cb(new Error('mappingFile must be a .csv or .txt file'));
          return;
        }
        cb(null, true);
        return;
      }
      cb(new Error(`Unexpected file field: ${file.fieldname}`));
    },
    limits: { fileSize: 1024 * 1024 * 1024, files: maxFiles },
  });
}

/**
 * The upload step: TICKET-MIGRATION admin access first, as the Express route checked it before
 * taking any file (the route's own access check runs again after, unchanged); then the files. A
 * rejected file is the same answer as before (the app's error handler).
 */
function adminUpload(parse: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void migrationAdmin(req, res, (authError?: unknown) => {
      if (authError) {
        next(authError);
        return;
      }
      parse(req, res, (uploadError?: unknown) => {
        if (uploadError) {
          errorHandler(uploadError as Error, req, res, next);
          return;
        }
        next();
      });
    });
  };
}

const single = multerFor('xyne-whatsapp-imports', 'archive', 'archive must be a .zip file', 2);
const bulk = multerFor('xyne-whatsapp-bulk-imports', 'archives', 'archives must be .zip files', 201);

/** One chat archive (`archive`) and an optional `mappingFile`: preview and execute. */
export const chatArchiveUpload: RequestHandler = adminUpload(
  single.fields([
    { name: 'archive', maxCount: 1 },
    { name: 'mappingFile', maxCount: 1 },
  ]),
);

/** Up to 200 chat archives (`archives`): bulk stage. */
export const bulkArchivesUpload: RequestHandler = adminUpload(bulk.fields([{ name: 'archives', maxCount: 200 }]));

/** An optional `mappingFile`: bulk preview and start. */
export const bulkMappingUpload: RequestHandler = adminUpload(bulk.fields([{ name: 'mappingFile', maxCount: 1 }]));

/** The first uploaded file of `field`, if any. */
export function uploadedFile(files: Express.Multer.File[] | undefined, field: string): Express.Multer.File | undefined {
  return files?.find((file) => file.fieldname === field);
}
