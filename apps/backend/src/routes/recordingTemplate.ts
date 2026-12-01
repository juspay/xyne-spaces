import express, { Router } from 'express';
import { recordingTemplateController } from '@/controllers/recordingTemplateController';

const router = Router();

/**
 * Routes the Xyne egress calls to record an end-to-end encrypted call. Egress is not a
 * signed-in user: it proves itself with a LiveKit recorder token it signs, verified in the
 * controller. Its keys come from the encryption service; the backend only relays them.
 */
// The Xyne egress fork asks for the key of a call keyed by the encryption service, for the template.
router.post('/egress-call-key', express.json({ limit: '16kb' }), recordingTemplateController.egressCallKey);
// The Xyne egress fork asks whether to encrypt an egress's uploads, and with which key.
router.post('/egress-storage-key', express.json({ limit: '16kb' }), recordingTemplateController.egressStorageKey);

export default router;
