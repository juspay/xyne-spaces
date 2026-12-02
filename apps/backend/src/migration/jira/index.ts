import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { jiraMigrationController as controller } from '@/controllers/jiraMigrationController';

/**
 * The Jira migration routes still on Express: the ones that fetch issues and comments from Jira
 * (the backend holds that content as plain text, so they stay here as they were). Every other
 * Jira migration route is typed (api.migration.jira, src/api/routes.ts).
 */
const router = Router();
const jiraMigrationAdminAuth = authorize('TICKET-MIGRATION', AccessType.ADMIN);

router.post('/preview', authMiddleware.authenticate, jiraMigrationAdminAuth, controller.preview);
router.post('/resolve-users', authMiddleware.authenticate, jiraMigrationAdminAuth, controller.resolveUsers);
router.post('/execute', authMiddleware.authenticate, jiraMigrationAdminAuth, controller.execute);
router.post('/bulk-execute', authMiddleware.authenticate, jiraMigrationAdminAuth, controller.bulkExecute);

export default router;
