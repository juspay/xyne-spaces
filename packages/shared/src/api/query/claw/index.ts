import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Read queries over Spaces data for Claw (/query/claw): claw's MCP and the dashboard's React artifacts ──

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
    body: z.record(z.string(), z.unknown()),
    response: z.object({ data: z.unknown() }),
  },
});
