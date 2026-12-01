import { Router } from 'express';
import { FlowController } from '@/apps/controllers/flowController';

/**
 * Flow UI card actions from the dashboard and the mobile app: a signed-in user clicks a
 * button on an app's flow card. Mounted at /api/flow behind authMiddleware.authenticate.
 *
 * Kept out of /api/apps on purpose: with the ingress transit proxy deployed, everything
 * under /api/apps is routed through it, and it decrypts every reply as if the caller were a
 * bot. This caller is a browser whose reply is transit-encrypted for its own session key, so
 * the proxy cannot open it and answers 502 "Response could not be decrypted".
 */
const router = Router();
const flowController = new FlowController();

router.post('/action', flowController.executeAction);

export default router;
