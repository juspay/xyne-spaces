import { z } from 'zod';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import { logger } from '@/utils/logger';
import { runM1, setM1Stopped, statusM1 } from '@/services/canvasMigration/m1';
import { restoreM1 } from '@/services/canvasMigration/restore';

const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };
/** Bad input is a 400, not the ZodError's 500. */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw zodErrorToAppError(parsed.error);
  return parsed.data;
}
/** Only the canvases these users created. A query string gives `a,b` or a repeated key. */
export const userIds = z.preprocess(v => (typeof v === 'string' ? v.split(',') : v), z.array(z.string().min(1)).min(1).max(100)).optional();

/** POST /admin/canvas-migration/m1/run */
export const canvasMigrationM1Run = controller(api.admin.canvasMigration.m1Run, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(z.object({
    dryRun: z.boolean().default(true),
    batchSize: z.number().int().min(1).max(500).default(50),
    cursor: z.string().nullable().default(null),
    concurrency: z.number().int().min(1).max(10).default(1),
    userIds,
  }), input.body ?? {});
  logger.info('[canvas-migration] m1 run called', { actorId: input.user?.id, ...opts });
  const result = await runM1(opts);
  logger.info('[canvas-migration] m1 page', { ...opts, ...result });
  return { success: true as const, ...result };
});

/** GET /admin/canvas-migration/status */
export const canvasMigrationStatus = controller(api.admin.canvasMigration.status, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(z.object({ userIds }), input.query ?? {});
  logger.info('[canvas-migration] m1 status called', { actorId: input.user?.id, ...opts });
  return { success: true as const, ...(await statusM1(opts.userIds)) };
});

/** POST /admin/canvas-migration/restore */
export const canvasMigrationRestore = controller(api.admin.canvasMigration.restore, { checks: backfillAdmin }, async (input) => {
  const opts = parseInput(z.object({
    canvasIds: z.array(z.string().min(1)).min(1).max(100).optional(),
    userIds,
    cursor: z.string().nullable().default(null),
    limit: z.number().int().min(1).max(100).default(50),
    dryRun: z.boolean().default(true),
  }).refine(o => !o.canvasIds !== !o.userIds, { message: 'Give canvasIds or userIds, not both' }), input.body ?? {});
  logger.info('[canvas-migration] m1 restore called', { actorId: input.user?.id, ...opts });
  const result = await restoreM1(opts);
  logger.info('[canvas-migration] m1 restore', result);
  if (opts.canvasIds && result.conflicts.length === opts.canvasIds.length) throw new AppError(`Edited after the migration, not restored: ${result.conflicts.join(', ')}`, 409, 'CANVAS_REV_CONFLICT');
  return { success: true as const, ...result };
});

export const canvasMigrationStop = controller(api.admin.canvasMigration.stop, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] stop called', { actorId: input.user?.id });
  await setM1Stopped(true);
  return { success: true as const, stopped: true };
});

export const canvasMigrationResume = controller(api.admin.canvasMigration.resume, { checks: backfillAdmin }, async (input) => {
  logger.info('[canvas-migration] resume called', { actorId: input.user?.id });
  await setM1Stopped(false);
  return { success: true as const, stopped: false };
});
