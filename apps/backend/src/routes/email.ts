import { Router } from 'express';
import { EmailController } from '../controllers/emailController';
import { authMiddleware } from '../middleware/auth';

const router = Router();
const emailController = new EmailController();

// Typed routes (api.email: the two upload-attachments routes) are served by the API router;
// their upload step and limits live with ZohoUploadController.

// Send email reply (REPLY or REPLY_ALL)
router.post('/:conversationId/reply', authMiddleware.authenticate, emailController.replyToEmail);

// Full auto-draft conversation (read-through to claw; not stored). Replayed in

// Fork the auto-draft session into a private thread for this user. Called only

export default router;
