import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import { backfillSdlcRepoCredentials as backfill } from '@/bypassAcl/sdlcServices';
import { backfillYSweetDocKeys } from '@/services/ysweetDocKeys';
import { emailReadFlagBackfillOptions, startEmailReadFlagBackfill } from '@/controllers/emailReadFlagBackfillController';

// ─── SDLC repo credential backfill (/admin/sdlc-repo-credential-backfill) ─────
// Moved from routes/sdlcRepoCredentialBackfill.ts. The service opens its own runAsSystem scope
// (it spans every workspace), so the routes are not workspace-scoped.

const TAG = '[sdlc-repo-credential-backfill]';

/** The backfill admins (TICKET-MIGRATION admin), as backfillMountGuard and the router's own check required. */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };

/** GET /admin/sdlc-repo-credential-backfill/status: `pending` is the work left. */
export const sdlcRepoCredentialBackfillStatus = controller(
  api.admin.sdlcRepoCredentialBackfill.status,
  { checks: backfillAdmin },
  async () => {
    const { pending, legacyCredentials } = await backfill(true);
    return { success: true as const, pending, legacyCredentials };
  },
);

/** POST /admin/sdlc-repo-credential-backfill/run: body `{ dryRun?: true }`. A bad body throws (the error handler answers), as before. */
export const sdlcRepoCredentialBackfillRun = controller(
  api.admin.sdlcRepoCredentialBackfill.run,
  { checks: backfillAdmin },
  async (input) => {
    const { dryRun } = z.object({ dryRun: z.boolean().default(true) }).parse(input.body ?? {});
    const result = await backfill(dryRun);
    logger.info(`${TAG} finished`, { dryRun, pending: result.pending, updated: result.updated });
    return { success: true as const, ...result };
  },
);

/** POST /admin/ysweet-doc-key-backfill/run: body `{ dryRun?: true, cursor?, limit?: 200 }`. */
export const ysweetDocKeyBackfillRun = controller(
  api.admin.ysweetDocKeyBackfill.run,
  { checks: backfillAdmin },
  async (input) => {
    const opts = z
      .object({ dryRun: z.boolean().default(true), cursor: z.string().nullable().default(null), limit: z.number().int().min(1).max(1000).default(200) })
      .parse(input.body ?? {});
    const result = await backfillYSweetDocKeys(opts);
    logger.info('[ysweet-doc-key-backfill] page done', { ...opts, ...result, failed: result.failed.length });
    return { success: true as const, dryRun: opts.dryRun, ...result };
  },
);

// ─── email_reads.hasNewEmail backfill (/admin/email-read-flag-backfill) ─────────
// Moved from routes/emailReadFlagBackfill.ts (mounted by the private overlay). The backfill runs
// as the system actor across every workspace, so the route is not workspace-scoped.

/** POST /admin/email-read-flag-backfill: answers 202 with the run's options, then runs it in the background. */
export const emailReadFlagBackfillRun = controller(
  api.admin.emailReadFlagBackfill.run,
  { checks: backfillAdmin },
  async (input, reply) => {
    const options = emailReadFlagBackfillOptions(input.body);
    startEmailReadFlagBackfill(options);
    reply.status(202);
    return {
      success: true as const,
      message: options.dryRun
        ? 'Email read flag backfill dry run started in background'
        : 'Email read flag backfill started in background',
      data: options,
      timestamp: new Date().toISOString(),
    };
  },
);
