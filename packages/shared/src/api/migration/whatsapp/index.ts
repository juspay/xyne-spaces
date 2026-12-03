import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── WhatsApp migration (/migration/whatsapp/...). TICKET-MIGRATION admins. ──
// Imports exported WhatsApp chats (one archive, or many in bulk), and reports on and removes
// earlier imports. Previews, sources and job records are the migration services' own objects,
// passed through. The archives and mapping files are multipart uploads that stay plaintext
// (`/migration/*` is on PLAINTEXT_FILE_ROUTES): the backend parses them. Their other fields are
// read and checked by the handlers; chat names and participants are plain in the answers.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });

/** `/migration/whatsapp`. Key order is the mount order. */
export const whatsapp = route('/whatsapp', {
  /** Multipart `archive` (a .zip export) and optional `mappingFile`: what the import would bring in. */
  preview: { method: 'POST', path: '/preview', body: openBody, response: ok(serviceObject) },
  /** Multipart `archive` and `mappingFile`, `targetChannelId`: starts an import in the background (`status`). */
  execute: { method: 'POST', path: '/execute', body: openBody, response: ok(z.object({ jobId: z.string() })) },
  /** Multipart `archives` (up to 200 .zip exports): stores them for a bulk import. */
  bulkStage: {
    method: 'POST',
    path: '/bulk/stage',
    body: openBody,
    response: ok(
      z.object({
        stagedFiles: z.array(z.object({ stagedFileId: z.string(), originalName: z.string(), gcsPath: z.string(), size: z.number() })),
      }),
    ),
  },
  /** `jobs` (staged file → channel) and the mappings: each staged archive's preview. */
  bulkPreview: { method: 'POST', path: '/bulk/preview', body: openBody, response: ok(z.object({ validationResults: z.array(serviceObject) })) },
  /** `jobs` and the mappings, after a clean preview: starts the imports. */
  bulkStart: { method: 'POST', path: '/bulk/start', body: openBody, response: ok(z.object({ jobs: z.array(serviceObject) })) },
  /** Earlier imports into a channel. */
  sources: {
    method: 'GET',
    path: '/sources',
    query: z.object({ targetChannelId: z.string().optional() }),
    response: z.object({ success: z.literal(true), data: z.array(serviceObject) }),
  },
  status: {
    method: 'GET',
    path: '/status/:jobId',
    params: jobIdParams,
    response: z.object({ success: z.literal(true), data: serviceObject }),
  },
  /** Removes an earlier import from a channel (a dry run unless `dryRun: false`). */
  purge: {
    method: 'POST',
    path: '/purge',
    body: openBody,
    response: z.object({ success: z.literal(true), data: serviceObject }),
  },
});
