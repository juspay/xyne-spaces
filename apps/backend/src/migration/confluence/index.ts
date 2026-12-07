import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { ConfluenceMigrationController } from '@/controllers/confluenceMigrationController';

const router = Router();
const controller = new ConfluenceMigrationController();
const confluenceMigrationAdminAuth = authorize('CONFLUENCE-MIGRATION', AccessType.ADMIN);

router.post('/preview', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(confluenceMigrationAdminAuth), trackHttpHandler(controller.preview));
router.post('/execute', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(confluenceMigrationAdminAuth), trackHttpHandler(controller.execute));
router.get('/status/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(confluenceMigrationAdminAuth), trackHttpHandler(controller.status));
router.get('/history', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(confluenceMigrationAdminAuth), trackHttpHandler(controller.history));

export default router;
