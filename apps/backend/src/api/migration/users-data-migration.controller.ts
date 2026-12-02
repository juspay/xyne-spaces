import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { userPresenceBackfillService, type PresenceBackfillConfig } from '@/services/userPresenceBackfillService';
import { logger } from '@/utils/logger';

/**
 * POST /migration/users-data-migration/backfill-presence-status (formerly
 * /migrate/api/users-data-migration/...): copies presence status fields into users, synchronously.
 */
export const backfillPresenceStatus = controller(api.migration.usersDataMigration.backfillPresenceStatus, async ({ body }) => {
  try {
    const config: Partial<PresenceBackfillConfig> = {};
    if (body.batchSize !== undefined) config.batchSize = body.batchSize;
    if (body.sleepMs !== undefined) config.sleepMs = body.sleepMs;

    logger.info('[USER-MIGRATION] Presence status backfill starting', config);
    const result = await userPresenceBackfillService.backfillPresenceToUsers(config);

    return { success: true as const, data: result as unknown as Record<string, unknown>, timestamp: new Date().toISOString() };
  } catch (error) {
    logger.error('[USER-MIGRATION] Presence status backfill failed', error);
    throw new ContractError(500, {
      success: false,
      error: 'Presence status backfill failed',
      message: error instanceof Error ? error.message : 'Unknown error',
      timestamp: new Date().toISOString(),
    });
  }
});
