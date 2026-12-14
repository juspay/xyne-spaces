import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { commaList } from '../../claw-query.js';

// ── Knowledge-base files for Claw (/collections/claw), app login ──
// Reads for the Spaces MCP tools, with the caller's collection-item ACL and workspace.

/** `/collections/claw`. */
export const claw = route('/claw', {
  /**
   * The current version of each file in `fileIds` (comma-separated, at most 200: the stable file id
   * Vespa indexes it under), when the caller can read its collection. Deleted files are left out.
   */
  items: {
    method: 'GET',
    path: '/items',
    query: z.object({
      fileIds: commaList(200),
    }),
    response: z.object({
      items: z.array(
        z.object({ id: z.string(), fileId: z.string() }),
      ),
    }),
  },
});
