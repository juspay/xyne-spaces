import { Router } from 'express';
import { AccessType } from '@xyne/shared';
import { authMiddleware } from '@/middleware/auth';
import { authorize } from '@/middleware/authorize';
import { UnknownGroupBackfillController } from '@/controllers/unknownGroupBackfillController';

/**
 * The clean-up route still on Express: the unknown-group backfill, which re-fetches the original
 * messages from Slack and rewrites stored message text (the backend holds that content as plain
 * text, so it stays here as it was). The other clean-ups are typed (api.migration.cleanup).
 */
const router = Router();
const migrationAdminAuth = authorize('TICKET-MIGRATION', AccessType.ADMIN);

/**
 * POST /api/migration/cleanup/unknown-group-backfill
 * Body: {
 *   // Single channel
 *   slackChannelId?: string,
 *   xynespacesChannelId?: string,
 *
 *   // Multiple channels (processed one after another)
 *   channels?: { "<slackChannelId>": "<xynespacesChannelId>", ... },
 *
 *   dryRun?: boolean,    // default true — log only, no DB writes
 *   batchSize?: number,  // conversations per batch (default 20)
 *   delayMs?: number     // ms between batches (default 2000)
 * }
 *
 * Memory model: all message data is batch-scoped (GC'd after each batch).
 * Only conversation IDs are held across the full run — safe for 15k+ messages.
 */
router.post('/unknown-group-backfill', authMiddleware.authenticate, migrationAdminAuth, UnknownGroupBackfillController.triggerBackfill);

export default router;
