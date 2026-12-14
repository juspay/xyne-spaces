import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import { backfillM2, statusM2, verifyM2 } from '@/services/canvasMigration/m2';
import { parseInput, userIds } from './canvasMigrationM1Controller';
import { sweepCanvasVersionObjects } from '@/services/canvasMigration/sweep';
import { repairYSweetDocKeys } from '@/services/ysweetDocKeys';

const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };
const page = {
  batchSize: z.number().int().min(1).max(1000).default(100),
  cursor: z.string().nullable().default(null),
  userIds,
};

export const canvasMigrationM2Backfill = controller(api.admin.canvasMigration.m2Backfill, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(
    z.object({ ...page, dryRun: z.boolean().default(true), concurrency: z.number().int().min(1).max(20).default(1) }),
    input.body ?? {},
  );
  logger.info('[canvas-migration] m2 backfill called', { actorId: input.user?.id, ...opts });
  const result = await backfillM2(opts);
  logger.info('[canvas-migration] m2 backfill page', { ...opts, ...result, failures: result.failures.length });
  return { success: true as const, ...result };
});

export const canvasMigrationM2Verify = controller(api.admin.canvasMigration.m2Verify, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(z.object(page), input.body ?? {});
  const result = await verifyM2(opts);
  logger.info('[canvas-migration] m2 verify page', { ...opts, scanned: result.scanned, missing: result.missing.length, mismatches: result.mismatches.length });
  return { success: true as const, ...result };
});

export const canvasMigrationM2Status = controller(api.admin.canvasMigration.m2Status, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(z.object({ userIds }), input.query ?? {});
  logger.info('[canvas-migration] m2 status called', { actorId: input.user?.id, ...opts });
  return { success: true as const, ...(await statusM2(opts.userIds)) };
});

export const canvasMigrationSweep = controller(api.admin.canvasMigration.sweep, { checks: backfillAdmin }, async (input) => {
  const { dryRun } = parseInput(z.object({ dryRun: z.boolean().default(true) }), input.body ?? {});
  logger.info('[canvas-migration] sweep called', { actorId: input.user?.id, dryRun });
  const result = await sweepCanvasVersionObjects({ dryRun });
  logger.info('[canvas-migration] sweep', { dryRun, scanned: result.scanned, orphanObjects: result.orphanObjects });
  return { success: true as const, ...result };
});

export const canvasMigrationDocKeyRepair = controller(api.admin.canvasMigration.docKeyRepair, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(
    z.object({
      dryRun: z.boolean().default(true),
      cursor: z.string().nullable().default(null),
      limit: z.number().int().min(1).max(500).default(200),
      canvasIds: z.array(z.string().min(1)).min(1).max(100).optional(),
    }),
    input.body ?? {},
  );
  logger.info('[canvas-migration] doc key repair called', { actorId: input.user?.id, ...opts });
  const result = await repairYSweetDocKeys(opts);
  logger.info('[canvas-migration] doc key repair', { ...opts, ...result });
  return { success: true as const, ...result };
});
