import { trackHttpHandler } from '@/utils/httpWork';
import express from 'express';
import { CanvasController } from '../controllers/canvasController.js';
import { MessageAttachmentRepository } from '../database/repositories/messageAttachmentRepository.js';
import { uploadSingle } from '../middleware/upload.js';

// Labels, mentions, the session create and the upload are typed routes (api/canvas). Left here,
// for the Claw mount (/api/canvas/claw/..., app or user login): create and upload. The typed
// POST /api/canvas/create and /upload are mounted first, so the session mount's copies are not reached.
const router = express.Router();
const messageAttachmentRepository = new MessageAttachmentRepository();
const canvasController = new CanvasController(messageAttachmentRepository);

router.post('/create', trackHttpHandler(canvasController.createCanvas));
router.post('/upload', uploadSingle(), trackHttpHandler(canvasController.uploadFile));

export default router;
