import express, { Router } from 'express';
import { recordingTemplateController } from '@/controllers/recordingTemplateController';

const router = Router();

/**
 * Routes for the page LiveKit egress opens to record an end-to-end encrypted call
 * (dashboard recording-template.html). Egress is not a signed-in user: the caller proves
 * itself with the LiveKit recorder token egress hands the page, verified in the controller.
 */
router.post('/call-key', express.json({ limit: '16kb' }), recordingTemplateController.callKey);
// The Xyne egress fork asks for the key of a call keyed by the encryption service, for the template.
router.post('/egress-call-key', express.json({ limit: '16kb' }), recordingTemplateController.egressCallKey);
// The Xyne egress fork asks whether to encrypt an egress's uploads, and with which key.
router.post('/egress-storage-key', express.json({ limit: '16kb' }), recordingTemplateController.egressStorageKey);

export default router;
