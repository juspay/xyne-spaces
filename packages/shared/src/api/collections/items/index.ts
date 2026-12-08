import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { versions } from './versions/index.js';

// ── A collection's files and folders by id (/collections/items/...) ──

const itemId = z.object({ itemId: z.string() });

/** `/collections/items`: downloads, a chunk's highlight snippet, the raw Vespa doc, versions. Key order is the mount order. */
export const items = route('/items', {
  /** The latest version's bytes, as an attachment. */
  download: {
    method: 'GET',
    path: '/:itemId/download',
    params: itemId,
    response: z.never(),
    file: true,
  },
  /** One chunk's plain-text snippet and pages (pdf.js find-based citation highlighting). The handler checks `index`. */
  chunk: {
    method: 'GET',
    path: '/:itemId/chunk',
    params: itemId,
    query: z.object({ index: z.unknown().optional() }),
    response: z.object({
      chunkText: z.string().nullable(),
      pageNumber: z.number().nullable(),
      pages: z.array(z.number()),
    }),
  },
  /** The file's raw Vespa fields, passed through. */
  vespaDoc: {
    method: 'GET',
    path: '/:itemId/vespa-doc',
    params: itemId,
    response: z.object({
      docId: z.string(),
      itemId: z.string(),
      collectionId: z.string(),
      name: z.string(),
      fields: z.record(z.string(), z.unknown()),
    }),
  },
  /** A folder (recursively) as a zip, streamed as it is built. */
  downloadFolder: {
    method: 'GET',
    path: '/:itemId/download-folder',
    params: itemId,
    response: z.never(),
    file: true,
  },
  versions,
});
