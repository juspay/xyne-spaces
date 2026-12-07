import { trackHttpHandler } from '@/utils/httpWork';
/**
 * Migration Routes Index
 * Routes migration requests to appropriate handlers (slack, jira, zoho, etc.)
 */

import express, { Router } from 'express';
import { workspaceScopedRoute } from '@/database/tenant/context';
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
router.use('/slack', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(slackRoutes));

// Self-serve Slack migration dashboard API (auth-gated, tenant-scoped) — migration pod at /migrate/api/migration/slack-migration/*.
router.use('/slack-migration', trackHttpHandler(authMiddleware.authenticate), trackHttpHandler(workspaceScopedRoute), trackHttpHandler(selfServeSlackRoutes));

// Route to Jira migration
router.use('/jira', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(jiraRoutes));

// Route to WhatsApp migration
router.use('/whatsapp', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(whatsappRoutes));

// Route to Confluence migration
router.use('/confluence', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(confluenceRoutes));

// Cleanup routes
router.use('/cleanup', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(cleanupRoutes));


// User activation routes (accessible at /migrate/api/migration/user-activation)
router.use('/user-activation', trackHttpHandler(userActivationRoutes));

// Vespa workspace/orgId backfill (accessible at /migrate/api/migration/vespa-workspace-backfill)
router.use('/vespa-workspace-backfill', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(vespaWorkspaceBackfillRoutes));

// Role-framework backfill (accessible at /migrate/api/migration/role-framework-backfill)
router.use('/role-framework-backfill', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(roleFrameworkBackfillRoutes));

// Admin migration utilities
router.use('/admin', trackHttpHandler(workspaceScopedRoute), trackHttpHandler(adminRoutes));

export default router;
