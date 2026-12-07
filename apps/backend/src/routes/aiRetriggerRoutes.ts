import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AiRetriggerController } from '../controllers/aiRetriggerController.js';

const router = Router({ mergeParams: true });
const controller = new AiRetriggerController();

// GET  /channels/:channelId/ai-retrigger/status
// POST /channels/:channelId/ai-retrigger
router.get('/status', trackHttpHandler(controller.getStatus));
router.post('/', trackHttpHandler(controller.retrigger));

export default router;
