import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import multer from 'multer';
import { tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { Request } from 'express';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { whatsappMigrationController as controller } from '@/controllers/whatsappMigrationController';
import whatsappBulkRoutes from '@/migration/whatsappBulk';

/**
 * The WhatsApp migration routes still on Express: the ones that take a chat archive and parse it
 * (the backend reads that content as plain text, so they stay here as they were), and the bulk
 * routes. Sources, status and purge are typed (api.migration.whatsapp, src/api/routes.ts).
 */
const router = Router();
const whatsappMigrationAdminAuth = authorize('TICKET-MIGRATION', AccessType.ADMIN);

const uploadDir = join(tmpdir(), 'xyne-whatsapp-imports');
mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  dest: uploadDir,
  fileFilter: (_req: Request, file, cb) => {
    const fileName = file.originalname.toLowerCase();
    if (file.fieldname === 'archive') {
      const isZip =
        fileName.endsWith('.zip') ||
        file.mimetype === 'application/zip' ||
        file.mimetype === 'application/x-zip-compressed';
      if (!isZip) {
        cb(new Error('archive must be a .zip file'));
        return;
      }
      cb(null, true);
      return;
    }

    if (file.fieldname === 'mappingFile') {
      const isAllowedText =
        fileName.endsWith('.csv') ||
        fileName.endsWith('.txt') ||
        file.mimetype === 'text/csv' ||
        file.mimetype === 'text/plain' ||
        file.mimetype === 'application/vnd.ms-excel';
      if (!isAllowedText) {
        cb(new Error('mappingFile must be a .csv or .txt file'));
        return;
      }
      cb(null, true);
      return;
    }

    cb(new Error(`Unexpected file field: ${file.fieldname}`));
  },
  limits: {
    fileSize: 1024 * 1024 * 1024,
    files: 2,
  },
});

router.post(
  '/preview',
  authMiddleware.authenticate,
  whatsappMigrationAdminAuth,
  upload.fields([
    { name: 'archive', maxCount: 1 },
    { name: 'mappingFile', maxCount: 1 },
  ]),
  controller.preview,
);
router.post(
  '/execute',
  authMiddleware.authenticate,
  whatsappMigrationAdminAuth,
  upload.fields([
    { name: 'archive', maxCount: 1 },
    { name: 'mappingFile', maxCount: 1 },
  ]),
  controller.execute,
);
router.use('/bulk', whatsappBulkRoutes);

export default router;
