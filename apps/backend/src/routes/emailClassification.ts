import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { EmailClassificationController } from '../controllers/emailClassificationController.js';

const router = Router({ mergeParams: true }); // mergeParams to access :channelId from parent
const controller = new EmailClassificationController();

// Preview
router.post('/preview', trackHttpHandler(controller.previewClassification));

router.get('/ai-categories', trackHttpHandler(controller.getAiCategories));

router.patch('/tickets/:ticketId/raw-field', trackHttpHandler(controller.patchRawField));
router.put('/tickets/:ticketId/override-values', trackHttpHandler(controller.overrideClassificationValues));

export default router;
