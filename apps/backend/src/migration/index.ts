/**
 * Migration routes still on Express, mounted at /api/migration where migration routes are on:
 * - the Slack migration bot's callbacks (slash commands and interactions), which verify Slack's
 *   signature over the exact raw body and answer in Slack's own formats, plain text included;
 * - the unknown-group backfill, which reads and rewrites stored message text (cleanUp.ts).
 * Every other migration API is a typed route (api.migration, src/api/routes.ts).
 */

import express, { Router } from 'express';
import { workspaceScopedRoute } from '@/database/tenant/context';
import slackRoutes from './slack';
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

// Clean-up: unknown-group backfill
router.use('/cleanup', workspaceScopedRoute, cleanupRoutes);

export default router;
