import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── Confluence migration (/migration/confluence/...). CONFLUENCE-MIGRATION admins. ──
// Imports a Confluence space as canvases, and reports on imports. Previews and job records are
// the migration services' own objects, passed through whole; bodies are read and checked by the
// handlers. The backend reads Confluence with the server's credentials: page titles and people
// are plain in previews and job status, and are encrypted at rest when an import writes them.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });

/** `/migration/confluence`. Key order is the mount order. */
export const confluence = route('/confluence', {
  /** What importing a space would create: its pages and sections, destinations, warnings. */
  preview: { method: 'POST', path: '/preview', body: openBody, response: ok(serviceObject) },
  /** Starts an import; it runs in the background (`status`). */
  execute: { method: 'POST', path: '/execute', body: openBody, response: ok(z.object({ jobId: z.string() })) },
  status: { method: 'GET', path: '/status/:jobId', params: jobIdParams, response: ok(serviceObject) },
  /** Canvases imported from Confluence, newest first (at most 500). */
  history: {
    method: 'GET',
    path: '/history',
    response: z.object({
      success: z.literal(true),
      data: z.array(
        z.object({
          canvasId: z.string(),
          /** Encrypted (canvases.title): sent as stored, encrypted for the caller by the response step. */
          title: unreadableString(),
          projectId: z.string().nullable(),
          channelId: z.string().nullable(),
          folderId: z.string().nullable(),
          spaceKey: z.unknown(),
          confluencePageId: z.unknown(),
          externalSourceUrl: z.unknown(),
          lastImportedAt: z.unknown(),
          updatedAt: z.string(),
        }),
      ),
    }),
  },
});
