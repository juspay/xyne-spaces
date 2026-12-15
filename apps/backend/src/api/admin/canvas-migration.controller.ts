import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { logger } from '@/utils/logger';
import { runM1, setM1Stopped, statusM1 } from '@/services/canvasMigration/m1';
import { restoreM1 } from '@/services/canvasMigration/restore';
import { backfillM2, statusM2, verifyM2 } from '@/services/canvasMigration/m2';
import { sweepCanvasVersionObjects } from '@/services/canvasMigration/sweep';
import { repairYSweetDocKeys } from '@/services/ysweetDocKeys';

// ─── Canvas content migration (/admin/canvas-migration) ──────────────────────
// The contract checks every body and query (defaults included); bad input is the framework's 400.

/** The backfill admins (TICKET-MIGRATION admin). */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };
const m = api.admin.canvasMigration;

export const canvasMigrationM1Run = controller(m.m1Run, { checks: backfillAdmin }, async (input) => {
  const opts = input.body;
  logger.info('[canvas-migration] m1 run called', { actorId: input.user?.id, ...opts });
  const result = await runM1(opts);
  logger.info('[canvas-migration] m1 page', { ...opts, ...result });
  return { success: true as const, ...result };
});

export const canvasMigrationStatus = controller(m.status, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] m1 status called', { actorId: input.user?.id, ...input.query });
  return { success: true as const, ...(await statusM1(input.query.userIds)) };
});

export const canvasMigrationRestore = controller(m.restore, { checks: backfillAdmin }, async (input) => {
  const opts = input.body;
  logger.info('[canvas-migration] m1 restore called', { actorId: input.user?.id, ...opts });
  const result = await restoreM1(opts);
  logger.info('[canvas-migration] m1 restore', result);
  return { success: true as const, ...result };
});

export const canvasMigrationStop = controller(m.stop, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] stop called', { actorId: input.user?.id });
  await setM1Stopped(true);
  return { success: true as const, stopped: true };
});

export const canvasMigrationResume = controller(m.resume, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] resume called', { actorId: input.user?.id });
  await setM1Stopped(false);
  return { success: true as const, stopped: false };
});

export const canvasMigrationM2Backfill = controller(m.m2Backfill, { checks: backfillAdmin }, async (input) => {
  const opts = input.body;
  logger.info('[canvas-migration] m2 backfill called', { actorId: input.user?.id, ...opts });
  const result = await backfillM2(opts);
  logger.info('[canvas-migration] m2 backfill page', { ...opts, ...result, failures: result.failures.length });
  return { success: true as const, ...result };
});

export const canvasMigrationM2Verify = controller(m.m2Verify, { checks: backfillAdmin }, async (input) => {
  const { batchSize, cursor, userIds } = input.body;
  const result = await verifyM2({ batchSize, cursor, userIds });
  logger.info('[canvas-migration] m2 verify page', { batchSize, cursor, userIds, scanned: result.scanned, missing: result.missing.length, mismatches: result.mismatches.length });
  return { success: true as const, ...result };
});

export const canvasMigrationM2Status = controller(m.m2Status, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] m2 status called', { actorId: input.user?.id, ...input.query });
  return { success: true as const, ...(await statusM2(input.query.userIds)) };
});

export const canvasMigrationSweep = controller(m.sweep, { checks: backfillAdmin }, async (input) => {
  const { dryRun } = input.body;
  logger.info('[canvas-migration] sweep called', { actorId: input.user?.id, dryRun });
  const result = await sweepCanvasVersionObjects({ dryRun });
  logger.info('[canvas-migration] sweep', { dryRun, scanned: result.scanned, orphanObjects: result.orphanObjects });
  return { success: true as const, ...result };
});

export const canvasMigrationDocKeyRepair = controller(m.docKeyRepair, { checks: backfillAdmin }, async (input) => {
  const opts = input.body;
  logger.info('[canvas-migration] doc key repair called', { actorId: input.user?.id, ...opts });
  const result = await repairYSweetDocKeys(opts);
  logger.info('[canvas-migration] doc key repair', { ...opts, ...result });
  return { success: true as const, ...result };
});
