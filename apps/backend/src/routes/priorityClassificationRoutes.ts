import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { PriorityClassificationController } from '../controllers/priorityClassificationController.js';

const router = Router({ mergeParams: true });
const controller = new PriorityClassificationController();

// POST /channels/:channelId/priority-classification/preview
router.post('/preview', trackHttpHandler(controller.previewClassification));

// PUT /channels/:channelId/priority-classification/config
router.put('/config', trackHttpHandler(controller.updateConfig));

export default router;
