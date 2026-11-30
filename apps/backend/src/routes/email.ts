import { Router } from 'express';
import { EmailController } from '../controllers/emailController';
import { authMiddleware } from '../middleware/auth';

const router = Router();
const emailController = new EmailController();

// Typed routes (api.email: the two upload-attachments routes) are served by the API router;
// their upload step and limits live with ZohoUploadController.

// Send email reply (REPLY or REPLY_ALL)
router.post('/:conversationId/reply', authMiddleware.authenticate, emailController.replyToEmail);

// Initiate a brand-new outbound email from an email channel
router.post('/compose', authMiddleware.authenticate, emailController.composeEmail);

router.get(
  '/:channelId/contacts',
  authMiddleware.authenticate,
  emailController.listContacts,
);

router.get('/people', authMiddleware.authenticate, emailController.listPeople);
router.get(
  '/:channelId/people',
  authMiddleware.authenticate,
  emailController.listPeople,
);

// List Claw agents added to this channel (for the auto-draft agent picker)
router.get(
  '/:channelId/claw-agents',
  authMiddleware.authenticate,
  emailController.listClawAgents,
);

// Full auto-draft conversation (read-through to claw; not stored). Replayed in
// Ask AI for anyone on the channel — the run itself belongs to the desk persona.
router.get(
  '/:conversationId/autodraft-transcript',
  authMiddleware.authenticate,
  emailController.getAutoDraftTranscript,
);

// Fork the auto-draft session into a private thread for this user. Called only
// when they choose to continue — reading creates nothing.
router.post(
  '/:conversationId/autodraft-continue',
  authMiddleware.authenticate,
  emailController.continueAutoDraft,
);


export default router;
