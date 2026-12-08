import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { GoogleService } from '@/services/googleService';
import { logger } from '@/utils/logger';

// ─── Google (Gmail) admin maintenance ───────────────────────────────────────

const TAG = '[GoogleAuth]';

/** A failure, as these routes have always answered it: 500 with the error's own message. */
function adminFailure(error: unknown, logMessage: string): ContractError {
  logger.error(logMessage, error);
  const message = (error as { message?: string } | null | undefined)?.message;
  return new ContractError(500, { success: false, error: message ?? 'Unknown error' });
}

/**
 * POST /integrations/google/admin/seed-sync-cursors
 * Give every active Gmail source a starting `lastSyncCursor` from `users.getProfile`.
 * Run before the cursor-resuming ingestion path ships.
 *
 * `?dryRun=true` previews. `?overwrite=true` replaces existing cursors — safe only
 * while nothing reads the column.
 *
 * Same ACL the migration/backfill endpoints use — a grantable resource permission
 * rather than a users.role string check.
 */
export const seedSyncCursors = controller(
  api.integrations.google.seedSyncCursors,
  { checks: { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) } },
  async ({ query, body, user }) => {
    try {
      const dryRun = query.dryRun === 'true' || body.dryRun === true;
      const overwrite = query.overwrite === 'true' || body.overwrite === true;

      const report = await GoogleService.seedSyncCursors({ dryRun, overwrite });

      logger.info(`${TAG} seed-sync-cursors finished`, {
        dryRun: report.dryRun,
        overwrite: report.overwrite,
        seededCount: report.seeded.length,
        skippedCount: report.skipped.length,
        requestedBy: user?.id,
      });
      return { success: true as const, ...report };
    } catch (error) {
      throw adminFailure(error, `${TAG} seed-sync-cursors failed`);
    }
  },
);

/**
 * POST /integrations/google/admin/migrate-to-shared-sub
 * One-shot migration: create shared subscription if missing, then delete every
 * legacy per-source `gmail-google-<src>-push`. Idempotent. Use `?dryRun=true`
 * (or `{ "dryRun": true }` in body) to preview before destroying anything.
 *
 * Auth: requires a logged-in user. Wrap with an admin role check if your
 * platform has one — this is a destructive operation.
 */
export const migrateToSharedSub = controller(api.integrations.google.migrateToSharedSub, async ({ query, body, user }) => {
  try {
    const dryRun = query.dryRun === 'true' || body.dryRun === true;
    const report = await GoogleService.migrateToSharedSubscription({ dryRun });
    logger.info(`${TAG} migration finished`, {
      dryRun: report.dryRun,
      shared: report.sharedSubscriptionName,
      created: report.sharedSubscriptionCreated,
      deletedCount: report.oldSubscriptionsDeleted.length,
      skippedCount: report.oldSubscriptionsSkipped.length,
      requestedBy: user?.id,
    });
    return { success: true as const, ...report };
  } catch (error) {
    throw adminFailure(error, `${TAG} migration failed`);
  }
});
