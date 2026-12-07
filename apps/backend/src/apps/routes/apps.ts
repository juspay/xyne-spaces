import { trackHttpHandler } from '@/utils/httpWork';
import express, { Router } from 'express';
import { incomingWebhookController } from '../controllers/incomingWebhookController';
import chatRoutes from './chat';
import fileRoutes from './files';
import ticketRoutes from './ticket';
import channelRoutes from './channel';
import emailRoutes from './email';
import callRoutes from './calls';
import workflowRoutes from './workflows';
import { authenticateApp } from '../middelware/authenticator';
import { uploadMultiple } from '@/middleware/upload';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { PlatformAdapterRegistry } from '../platform-adapters/types';
import { SlackAdapter } from '../platform-adapters/slack';

const router = Router();
const platformRegistry = new PlatformAdapterRegistry();

platformRegistry.register(new SlackAdapter());

// Typed routes: src/api (the router tree), contracts in @xyne/shared (packages/shared/src/api).
// The bot API only: every /api/apps request goes through the ingress transit proxy. The dashboard's routes
// (a user's login) are under /api/app-management (./appManagement.ts and src/api/app-management).


// Type-prefixed webhook routes must stay ABOVE the 3-segment catch-all below,
// otherwise the prefix is captured as :workspaceId.
router.post('/webhooks/sentinel/:workspaceId/:appId/:secret', trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handleSentinelIncoming));
// Amazon SNS posts JSON with `Content-Type: text/plain`, which the global
// express.json() ignores — parse the body as text here and JSON.parse it in the
// controller.
router.post('/webhooks/sns/:workspaceId/:appId/:secret', express.text({ type: '*/*', limit: '1mb' }), trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handleAmazonSnsIncoming));
router.post('/webhooks/pingdom/:workspaceId/:appId/:secret', express.text({ type: '*/*', limit: '1mb' }), trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handlePingdomIncoming));
router.post('/webhooks/gcp/:workspaceId/:appId/:secret', express.text({ type: '*/*', limit: '1mb' }), trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handleGcpIncoming));
router.post('/webhooks/hubspot/:workspaceId/:appId/:secret', express.text({ type: '*/*', limit: '1mb' }), trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handleHubspotIncoming));
router.post('/webhooks/:workspaceId/:appId/:secret', trackHttpHandler(webhookLimiter), trackHttpHandler(incomingWebhookController.handleIncoming));

// Channel routes
router.use("/channel", trackHttpHandler(authenticateApp), trackHttpHandler(channelRoutes));

// Chat routes
router.use("/chat", trackHttpHandler(authenticateApp), trackHttpHandler(chatRoutes));

// File routes
router.use('/files', trackHttpHandler(authenticateApp), trackHttpHandler(uploadMultiple), trackHttpHandler(fileRoutes));

// Ticket routes
router.use("/ticket", trackHttpHandler(authenticateApp), trackHttpHandler(ticketRoutes));



// Email routes
router.use("/email", trackHttpHandler(authenticateApp), trackHttpHandler(emailRoutes));

// Call routes
router.use("/calls", trackHttpHandler(authenticateApp), trackHttpHandler(callRoutes));

// Workflow routes
router.use("/workflows", trackHttpHandler(authenticateApp), trackHttpHandler(workflowRoutes));

// Platform adapter routes
platformRegistry.mountAll(router);

export default router;
