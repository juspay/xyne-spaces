import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { workspaceScopedRoute } from '@/database/tenant/context';
import { JiraMigrationController } from '@/controllers/jiraMigrationController';

const router = Router();
const controller = new JiraMigrationController();
const jiraMigrationAdminAuth = authorize('TICKET-MIGRATION', AccessType.ADMIN);

router.get('/boards', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.boards));
router.post('/preview', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.preview));
router.post('/resolve-users', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.resolveUsers));
router.post('/execute', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.execute));
router.post('/bulk-execute', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.bulkExecute));
router.post('/move-channel-project', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.moveChannelProject));
router.post('/move-jira-project-board', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.moveJiraProjectBoard));
router.post('/move-jira-project-channel', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.moveJiraProjectChannel));
router.post('/purge-project-migration', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(workspaceScopedRoute), trackHttpHandler(controller.purgeProjectMigration));
router.post('/delete-migrated-stage-eta', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(workspaceScopedRoute), trackHttpHandler(controller.deleteJiraMigratedStageEta));
router.post('/user-map/lookup', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.userMapLookup));
router.get('/status/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.status));
router.post('/pause/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.pause));
router.post('/resume/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.resume));
router.post('/stop/:jobId', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.stop));
router.get('/history', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(jiraMigrationAdminAuth), trackHttpHandler(controller.history));

export default router;
