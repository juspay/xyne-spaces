import { api } from '@xyne/shared';
import type { z } from 'zod';
import { deskMetricsController } from '@/controllers/deskMetricsController';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Agent-facing desk metrics (/desk-metrics/claw/...), the spaces-desk-metrics MCP tool ──
// The logic is DeskMetricsController's (the dashboard's /desk-metrics/desks shares desksFor).

/** GET /desk-metrics/claw/desks: the desks the caller manages. */
export const listClawDesks = controller(api.deskMetrics.claw.desks, async ({ user }) => {
  try {
    return await deskMetricsController.desksFor(user);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DeskMetrics] Failed to list desks', { error });
    throw new ContractError(500, { error: 'Failed to list desks' });
  }
});

/** The first three issues, as the controller has always answered them. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, {
    error: `Invalid request: ${issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .slice(0, 3)
      .join('; ')}`,
  });

/** POST /desk-metrics/claw/query */
export const queryDeskMetrics = controller(api.deskMetrics.claw.query, { invalidRequest }, async ({ body, user }) =>
  deskMetricsController.query(user, body),
);
