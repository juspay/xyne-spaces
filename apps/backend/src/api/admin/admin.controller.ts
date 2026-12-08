import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import { backfillSdlcRepoCredentials as backfill } from '@/bypassAcl/sdlcServices';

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
