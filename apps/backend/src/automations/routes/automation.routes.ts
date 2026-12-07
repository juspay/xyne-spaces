import { trackHttpHandler } from '@/utils/httpWork';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { uploadAutomationTemplates } from '@/middleware/upload';
import { AppError } from '@/middleware/errorHandler';
import { logger } from '@/utils/logger';
import { AutomationTemplateInputError, storeAutomationTemplates } from '../services/automation-template.service';

/**
 * The one untyped automations route: uploading a template attachment (multipart). Every other
 * /api/automations route is typed (src/api/automations).
 */
const router = Router();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  next();
});

router.post(
  '/attachments',
  trackHttpHandler(uploadAutomationTemplates),
  trackHttpHandler(async (req: Request, res: Response, next: NextFunction) => {
    const userId = req.user?.id;
    const workspaceId = req.user?.workspaceId;
    if (!userId || !workspaceId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    try {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const stepId = typeof req.body?.stepId === 'string' ? req.body.stepId : '';
      const attachments = await storeAutomationTemplates({ files, stepId, userId, workspaceId });
      res.json({ success: true, data: attachments, timestamp: new Date().toISOString() });
    } catch (error) {
      if (error instanceof AutomationTemplateInputError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
      }
      logger.error('[automations] template attachment upload failed', error);
      next(new AppError('Failed to upload template attachment', 500));
    }
  }),
);

export default router;
