import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── Confluence migration (/migration/confluence/...). CONFLUENCE-MIGRATION admins. ──
// Imports a Confluence space as canvases, and reports on imports. Previews and job records are
// the migration services' own objects, passed through whole; bodies are read and checked by the
// handlers. With the migration gateway on, the preview reads Confluence through the egress proxy
// and the encryption service's ingest: it holds people, ids and counts, never a page's body,
// and its page titles as `canvases.title` stores them, answered as `unreadableString()`. The
// import (`execute`) still reads Confluence with the server's credentials; its titles and
// people are plain in job status, and encrypted at rest when it writes them.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });

/** A preview: the migration service's object, with the page titles it carries marked encrypted. */
const previewAnswer = ok(
  z.looseObject({
    rootPages: z.array(z.looseObject({ title: unreadableString() })),
    sections: z.array(z.looseObject({ title: unreadableString() })),
    pageAuthorSamples: z.array(z.looseObject({ title: unreadableString() })),
  }),
);

/** `/migration/confluence`. Key order is the mount order. */
export const confluence = route('/confluence', {
  /**
   * What importing a space would create: its pages and sections, destinations, warnings. A
   * `sectionMappings` key names a top-level section by its id (or, with the gateway off, its title).
   */
  preview: { method: 'POST', path: '/preview', body: openBody, response: previewAnswer },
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
