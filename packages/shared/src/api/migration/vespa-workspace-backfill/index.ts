import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { jobIdParams } from '../shared.js';

// ── Vespa workspace backfill (/migration/vespa-workspace-backfill). VESPA writers. ──
// Writes the missing workspaceId / orgId into search documents, one schema or all. The run
// continues in the background; its status lives in the migration server's memory, so a restart
// loses it (the run is safe to start again: finished documents are skipped).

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
      statusEndpoint: z.string(),
    }),
  },
  status: {
    method: 'GET',
    path: '/status/:jobId',
    params: jobIdParams,
    response: z.object({
      jobId: z.string(),
      schema: z.string(),
      processed: z.number(),
      updated: z.number(),
      skipped: z.number(),
      failed: z.number(),
      notFound: z.number(),
      running: z.boolean(),
      error: z.string().optional(),
    }),
  },
});
