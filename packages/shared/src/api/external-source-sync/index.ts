import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── A desk's external sources (/external-source-sync/...): dashboard login; channel participants, checked by the
// handlers. The providers' webhooks (`/:sourceName/ingest`) need the raw body and stay untyped. ───

const channelId = z.object({ channelId: z.string().min(1) });

/** `/external-source-sync`: listing a desk's external sources and fetching from them. */
export const externalSourceSync = route('/external-source-sync', {
  /** The active sources the desk can fetch from. */
  sources: {
    method: 'GET',
    path: '/:channelId/sources',
    params: channelId,
    response: z.object({
      sources: z.array(
        z.object({
          sourceId: z.string(),
          sourceType: z.string(),
          displayName: z.string(),
          installedAppId: z.string().optional(),
          isActive: z.boolean(),
        }),
      ),
    }),
  },
  /** Queues a fetch of a date range (ISO 8601, required: checked by the handler), from one source or all of them. */
  refetch: {
    method: 'POST',
    path: '/:channelId/refetch',
    params: channelId,
    body: z.object({
      startDate: z.string().optional(),
      endDate: z.string().optional(),
      sourceId: z.string().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      queued: z.literal(true),
      jobs: z.array(z.object({ sourceId: z.string(), installedAppId: z.string().nullable(), jobId: z.string() })),
      jobId: z.string().optional(),
      skippedUnsupported: z.array(z.object({ sourceId: z.string(), sourceType: z.string(), reason: z.string() })).optional(),
    }),
  },
});
