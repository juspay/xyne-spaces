/**
 * Migration routes still on Express, mounted at /api/migration where migration routes are on:
 * - the Slack migration bot's callbacks (slash commands and interactions), which verify Slack's
 *   signature over the exact raw body;
 * - the routes where the backend holds imported content as plain text: fetched from Jira,
 *   Confluence or Slack with the backend's credentials, or parsed from an uploaded WhatsApp
 *   archive. They stay as they were.
 * Every other migration API is a typed route (api.migration, src/api/routes.ts).
 */

import express, { Router } from 'express';
import { workspaceScopedRoute } from '@/database/tenant/context';
import { authMiddleware } from '@/middleware/auth';
import slackRoutes from './slack';
import selfServeSlackRoutes from './self-serve';
import jiraRoutes from './jira';
import confluenceRoutes from './confluence';
import whatsappRoutes from './whatsapp';
import cleanupRoutes from './cleanUp';

const router = Router();

/**
 * Capture raw body bytes before parsing.
 * Required by verifySlackRequest to compute the exact HMAC Slack produces.
 */
function rawBodyCapture(req: any, _res: any, buf: Buffer, _encoding: string) {
  req.rawBody = buf.toString('utf8');
}

router.use(express.json({ limit: '50mb', verify: rawBodyCapture }));
router.use(express.urlencoded({ extended: true, limit: '50mb', verify: rawBodyCapture }));

// Slack migration bot: POST /slack/command and /slack/interactive
router.use('/slack', workspaceScopedRoute, slackRoutes);

// Self-serve Slack migration: submit, collect and ingest (auth-gated, tenant-scoped)
router.use('/slack-migration', authMiddleware.authenticate, workspaceScopedRoute, selfServeSlackRoutes);

// Jira migration: preview, resolve-users, execute, bulk-execute
router.use('/jira', workspaceScopedRoute, jiraRoutes);

// WhatsApp migration: preview, execute and the bulk routes
router.use('/whatsapp', workspaceScopedRoute, whatsappRoutes);

// Confluence migration: preview, execute, status
router.use('/confluence', workspaceScopedRoute, confluenceRoutes);

// Clean-up: unknown-group backfill
router.use('/cleanup', workspaceScopedRoute, cleanupRoutes);

export default router;
