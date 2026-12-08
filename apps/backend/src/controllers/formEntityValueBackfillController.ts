import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import {
  getFormEntityValueBackfillStatus,
  runFormEntityValueBackfill,
  type FormEntityValueBackfillOptions,
} from '@/bypassAcl/formEntityValueBackfillServices';

const TAG = '[FormEntityValueBackfill]';

const DEFAULT_BATCH_SIZE = 200;
const MAX_BATCH_SIZE = 1000;
const DEFAULT_DELAY_MS = 1_000;
/** Keeps one request under proxy timeouts. */
const DEFAULT_MAX_BATCHES = 20;

/** The backfill admins (TICKET-MIGRATION admin), as backfillMountGuard and the router's own check required. */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };

export class FormEntityValueBackfillController {
  private static buildOptions(body: unknown): FormEntityValueBackfillOptions {
    const payload = (body ?? {}) as Partial<FormEntityValueBackfillOptions>;
    return {
      batchSize:
        typeof payload.batchSize === 'number' && payload.batchSize > 0
          ? Math.min(Math.floor(payload.batchSize), MAX_BATCH_SIZE)
          : DEFAULT_BATCH_SIZE,
      delayMs:
        typeof payload.delayMs === 'number' && payload.delayMs >= 0 ? Math.floor(payload.delayMs) : DEFAULT_DELAY_MS,
      maxBatches:
        typeof payload.maxBatches === 'number' && payload.maxBatches > 0
          ? Math.floor(payload.maxBatches)
          : DEFAULT_MAX_BATCHES,
      dryRun: payload.dryRun === true,
      cursor: typeof payload.cursor === 'string' && payload.cursor.length > 0 ? payload.cursor : null,
    };
  }

  /**
   * POST /api/admin/form-entity-value-backfill/run
   * Body: { batchSize?: 200, delayMs?: 1000, maxBatches?: 20, dryRun?: false, cursor?: string }
   * Pass `nextCursor` from the previous response back as `cursor` to continue; repeat until `done`.
   */
  static run = controller(api.admin.formEntityValueBackfill.run, { checks: backfillAdmin }, async (input) => {
    const options = FormEntityValueBackfillController.buildOptions(input.body);
    logger.info(`${TAG} started`, { ...options });
    try {
      return await runFormEntityValueBackfill(options);
    } catch (error) {
      logger.error(`${TAG} failed`, {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw new ContractError(500, { success: false, error: 'Form entity value backfill failed' });
    }
  });

  /** GET /api/admin/form-entity-value-backfill/status */
  static status = controller(api.admin.formEntityValueBackfill.status, { checks: backfillAdmin }, async () => {
    try {
      return await getFormEntityValueBackfillStatus();
    } catch (error) {
      logger.error(`${TAG} status failed`, { error: error instanceof Error ? error.message : String(error) });
      throw new ContractError(500, { success: false, error: 'Failed to read backfill status' });
    }
  });
}
