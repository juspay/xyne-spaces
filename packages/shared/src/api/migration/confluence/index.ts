import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';

// ── Confluence migration (/migration/confluence/...). CONFLUENCE-MIGRATION admins. ──
// Canvases imported from a Confluence space. Preview, execute and status stay on the Express
// router (migration/confluence): they fetch pages from Confluence.


/** `/migration/confluence`. Key order is the mount order. */
export const confluence = route('/confluence', {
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
