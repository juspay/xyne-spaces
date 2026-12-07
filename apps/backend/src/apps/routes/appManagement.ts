import { trackHttpHandler } from '@/utils/httpWork';
import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { AppController } from '../controllers/appController';
import { fetchConfigController } from '../controllers/fetchConfigController';
import { ChatController } from '../controllers/chatController';
import { CommandController } from '../controllers/commandController';
import { authorize } from '@/middleware/authorize';
import { uploadConfig } from '@/middleware/upload';
import { authMiddleware } from '@/middleware/auth';
import { webhookLimiter } from '@/middleware/rateLimiters';

/**
 * The untyped dashboard routes of Xyne Apps, mounted at /api/app-management: a user's login, never a bot token.
 * They used to sit under /api/apps, but every /api/apps request goes through the ingress transit proxy, which
 * only handles bot traffic (it cannot open an answer encrypted for a user's session). The typed ones are in
 * src/api/app-management.
 */
const router = Router();
const appController = new AppController();
const chatController = new ChatController();
const commandController = new CommandController();

router.post('/upload-picture/:appId', trackHttpHandler(authMiddleware.authenticate), authorize('XYNE-APPS', AccessType.WRITE), uploadConfig.single('picture'), trackHttpHandler(appController.uploadBotPicture));

// App Desk history fetch config. The test route makes a real outbound call on the
// caller's behalf, so it is WRITE rather than READ.
router.put('/installed/:installedAppId/fetch-config', trackHttpHandler(authMiddleware.authenticate), authorize('XYNE-APPS', AccessType.WRITE), trackHttpHandler(fetchConfigController.putFetchConfig));
router.post('/installed/:installedAppId/fetch-config/test', trackHttpHandler(authMiddleware.authenticate), authorize('XYNE-APPS', AccessType.WRITE), trackHttpHandler(webhookLimiter), trackHttpHandler(fetchConfigController.testFetchConfig));

// A user's click on an app's message action.
router.post('/chat/action', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(chatController.dispatchAction));

// A user's slash command in a channel (dispatched when they press Enter).
router.post('/channel/:channelId/command', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(commandController.dispatchCommand));

export default router;
