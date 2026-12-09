import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Vespa workspace backfill (/migration/vespa-workspace-backfill). VESPA writers. ──
// Writes the missing workspaceId / orgId into search documents, one schema or all. The run
// continues in the background and reports its counts in the server logs (it is safe to start
// again: finished documents are skipped).

const backfillSettings = { schema: z.string().optional() };

/** `/migration/vespa-workspace-backfill`. Key order is the mount order. */
export const vespaWorkspaceBackfill = route('/vespa-workspace-backfill', {
  /** Starts a run (202). `schema` and `delayMs` may come in the body or the query string; the body wins. */
  trigger: {
    method: 'POST',
    path: '/trigger',
    query: z.object({ ...backfillSettings, delayMs: z.string().optional() }),
    body: z.object({ ...backfillSettings, delayMs: z.number().optional() }),
    response: z.object({
      jobId: z.string(),
      message: z.string(),
      schemas: z.array(z.string()),
      delayMs: z.number(),
    }),
  },
});
