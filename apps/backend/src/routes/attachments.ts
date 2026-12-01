import { Router } from 'express';
import { AttachmentController } from '../controllers/attachmentController';
import { uploadMultiple } from '../middleware/upload';

const router = Router();
const attachmentController = new AttachmentController();

// Typed routes (api.attachments: stream, download, thumbnail) are served by the API router.
// The upload stays here: the SDK dispatcher (api/sdk/direct.ts) still calls
// uploadAttachments as an Express handler.

// Upload attachments for an entity (e.g., IMPACT)
router.post(
  '/attachments/upload',
  uploadMultiple,
  attachmentController.uploadAttachments.bind(attachmentController),
);

export default router;
