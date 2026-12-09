import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import { backfillYSweetDocKeys } from '@/services/ysweetDocKeys';

/** The backfill admins (TICKET-MIGRATION admin), as backfillMountGuard and the router's own check required. */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };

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
