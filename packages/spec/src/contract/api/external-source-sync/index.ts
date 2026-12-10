import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── A desk's external sources (/external-source-sync/...): dashboard login; channel participants, checked by the
// handlers. And the providers' webhooks (`/:sourceName/ingest`): no login, each provider's
// adapter checks the request (an HMAC over the JSON body as sent, a JWT, a client state...)
// against the source's stored credentials. Their answers are the providers' own handshakes
// (plain text, or the adapter's JSON) besides the ingest results, so the controller writes them
// (`stream`). ───

const channelId = z.object({ channelId: z.string().min(1) });
const sourceName = z.object({ sourceName: z.string() });
/**
 * The providers' query parameters (Meta's `hub.mode` / `hub.challenge`, Microsoft Graph's
 * `validationToken`...): each adapter reads its own, so they are open here.
 */
const providerQuery = z.record(z.string(), z.unknown());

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
  /**
   * A provider checking the webhook address: plain-text `OK`, or with `hub.mode` (Meta's
   * subscription handshake) the adapter's answer (its challenge, or 404 for an unknown provider).
   */
  ingestCheck: {
    method: 'GET',
    path: '/:sourceName/ingest',
    params: sourceName,
    query: providerQuery,
    response: z.never(),
    stream: true,
  },
  /**
   * A provider's event (JSON up to 5mb, or urlencoded up to 50mb), ingested for the source it
   * authenticates as. The body is each provider's own payload, read by its adapter.
   */
  ingest: {
    method: 'POST',
    path: '/:sourceName/ingest',
    params: sourceName,
    query: providerQuery,
    body: z.unknown(),
    response: z.never(),
    stream: true,
  },
});
