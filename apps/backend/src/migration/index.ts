/**
 * Migration Routes Index
 * Routes migration requests to appropriate handlers (slack, jira, zoho, etc.)
 */

import express, { Router } from 'express';
import { inWorkspaceRoute } from '@/bypassAcl/base';
import { authMiddleware } from '@/middleware/auth';
import slackRoutes from './slack';
import selfServeSlackRoutes from './self-serve';
import jiraRoutes from './jira';
import confluenceRoutes from './confluence';
import whatsappRoutes from './whatsapp';
import adminRoutes from './admin';
import cleanupRoutes from './cleanUp';
import userActivationRoutes from '@/routes/userActivation';
import vespaWorkspaceBackfillRoutes from './vespaWorkspaceBackfill';
import roleFrameworkBackfillRoutes from './roleFrameworkBackfill';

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

// Route to Slack migration
router.use('/slack', inWorkspaceRoute('slack migration: imports for the whole workspace'), slackRoutes);

// Self-serve Slack migration dashboard API (auth-gated, tenant-scoped) — migration pod at /migrate/api/migration/slack-migration/*.
router.use(
  '/slack-migration',
  authMiddleware.authenticate,
  // After auth: the scope is opened from req.user.
  inWorkspaceRoute('self-serve slack migration: the import writes channels, users and messages for the whole workspace'),
  selfServeSlackRoutes,
);

// Route to Jira migration
router.use('/jira', inWorkspaceRoute('jira migration: imports for the whole workspace'), jiraRoutes);

// Route to WhatsApp migration
router.use('/whatsapp', inWorkspaceRoute('whatsapp migration: imports for the whole workspace'), whatsappRoutes);

// Route to Confluence migration
router.use('/confluence', inWorkspaceRoute('confluence migration: imports for the whole workspace'), confluenceRoutes);

// Cleanup routes
router.use('/cleanup', inWorkspaceRoute('migration cleanup: acts on the whole workspace'), cleanupRoutes);


// User activation routes (accessible at /migrate/api/migration/user-activation)
router.use('/user-activation', userActivationRoutes);

// Vespa workspace/orgId backfill (accessible at /migrate/api/migration/vespa-workspace-backfill)
router.use('/vespa-workspace-backfill', inWorkspaceRoute('vespa workspace backfill: the whole workspace'), vespaWorkspaceBackfillRoutes);

// Role-framework backfill (accessible at /migrate/api/migration/role-framework-backfill)
router.use('/role-framework-backfill', inWorkspaceRoute('role framework backfill: the whole workspace'), roleFrameworkBackfillRoutes);

// Admin migration utilities
router.use('/admin', inWorkspaceRoute('migration admin utilities: the whole workspace'), adminRoutes);

export default router;
