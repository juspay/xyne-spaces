import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Role-framework backfill (/migration/role-framework-backfill). TICKET-MIGRATION admins. ──
// Seeds and repairs role-framework rows across every workspace, one mode per run. Idempotent.

const backfillMode = z.enum(['seedDefaultRoles', 'userGroupMappingsRoleId', 'boardMetadata', 'stageApproversApproverType']);

/** `/migration/role-framework-backfill`. Key order is the mount order. */
export const roleFrameworkBackfill = route('/role-framework-backfill', {
  /** What is left to backfill, per mode. */
  stats: {
    method: 'GET',
    path: '/stats',
    response: z.object({ success: z.literal(true), data: z.object({ stats: z.record(z.string(), z.unknown()) }), timestamp: z.string() }),
  },
  /** Runs one mode to completion (a real run unless `dryRun: true`). An unknown `mode` is the handler's own 400. */
  run: {
    method: 'POST',
    path: '',
    body: z.object({
      mode: z.string().optional(),
      batchSize: z.number().optional(),
      delayMs: z.number().optional(),
      dryRun: z.boolean().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({
        runId: z.string(),
        mode: backfillMode,
        options: z.object({ batchSize: z.number(), delayMs: z.number(), dryRun: z.boolean() }),
        summary: z.object({ processed: z.number(), updated: z.number(), skipped: z.number(), errors: z.number() }),
      }),
      timestamp: z.string(),
    }),
  },
});
