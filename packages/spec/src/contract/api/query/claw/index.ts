import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Read queries over Spaces data for Claw (/query/claw): claw's MCP and the dashboard's React artifacts ──

/**
 * POST /query/claw: the QueryAST's keys. The backend checks the values itself (validateQueryAST,
 * with its own 400 messages), so they stay loose here. `include` and `select` are sent by Claw's
 * callers (xyne-claw-shared `QueryAST`) but are not part of the backend's QueryAST: it drops them.
 */
export const clawQueryBodySchema = z.object({
  model: z.unknown().optional(),
  operation: z.unknown().optional(),
  where: z.unknown().optional(),
  orderBy: z.unknown().optional(),
  take: z.unknown().optional(),
  skip: z.unknown().optional(),
  include: z.unknown().optional(),
  select: z.unknown().optional(),
});

/** `/query/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * A read query `{ model, operation, where, orderBy, take, skip }` (the backend's QueryAST,
   * checked there: allowed models, operators, depth). The answer's `data` is the rows (whole
   * Prisma rows of the model, so any shape) or a count. Rows hold stored content: through the
   * transit proxy the answer is re-encrypted for it (encryptAnswer).
   */
  run: {
    method: 'POST',
    path: '',
    body: clawQueryBodySchema,
    response: z.object({ data: z.unknown() }),
  },
});
