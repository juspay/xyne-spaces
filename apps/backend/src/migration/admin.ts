import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { StageReconstructionController } from '@/controllers/stageReconstructionController';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';

const router = Router();
const controller = new StageReconstructionController();
const migrationAdminAuth = authorize('TICKETS', AccessType.ADMIN);

router.post(
  '/reconstruct-stages',
  trackHttpHandler(authMiddleware.authenticate),
  trackHttpHandler(migrationAdminAuth),
  trackHttpHandler(controller.reconstructStages),
);

export default router;
