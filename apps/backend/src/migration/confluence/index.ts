import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { confluenceMigrationController as controller } from '@/controllers/confluenceMigrationController';

/**
 * The Confluence migration routes still on Express: the ones that fetch pages from Confluence or
 * report a running import (the backend holds that content as plain text, so they stay here as
 * they were). History is typed (api.migration.confluence, src/api/routes.ts).
 */
const router = Router();
const confluenceMigrationAdminAuth = authorize('CONFLUENCE-MIGRATION', AccessType.ADMIN);

router.post('/preview', authMiddleware.authenticate, confluenceMigrationAdminAuth, controller.preview);
router.post('/execute', authMiddleware.authenticate, confluenceMigrationAdminAuth, controller.execute);
router.get('/status/:jobId', authMiddleware.authenticate, confluenceMigrationAdminAuth, controller.status);

export default router;
