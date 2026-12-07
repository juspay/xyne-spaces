import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import multer from 'multer';
import { tmpdir } from 'os';
import { mkdirSync } from 'fs';
import { join } from 'path';
import type { Request } from 'express';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { WhatsAppMigrationController } from '@/controllers/whatsappMigrationController';
import whatsappBulkRoutes from '@/migration/whatsappBulk';

const router = Router();
const controller = new WhatsAppMigrationController();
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
  trackHttpHandler(authMiddleware.authenticate),
  trackHttpHandler(whatsappMigrationAdminAuth),
  upload.fields([
    { name: 'archive', maxCount: 1 },
    { name: 'mappingFile', maxCount: 1 },
  ]),
  trackHttpHandler(controller.preview),
);
router.post(
  '/execute',
  trackHttpHandler(authMiddleware.authenticate),
  trackHttpHandler(whatsappMigrationAdminAuth),
  upload.fields([
    { name: 'archive', maxCount: 1 },
    { name: 'mappingFile', maxCount: 1 },
  ]),
  trackHttpHandler(controller.execute),
);
router.get('/sources', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(whatsappMigrationAdminAuth), trackHttpHandler(controller.listSources));
router.get('/status/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(whatsappMigrationAdminAuth), trackHttpHandler(controller.status));
router.post('/purge', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(whatsappMigrationAdminAuth), trackHttpHandler(controller.purgeImport));
router.use('/bulk', trackHttpHandler(whatsappBulkRoutes));

export default router;
