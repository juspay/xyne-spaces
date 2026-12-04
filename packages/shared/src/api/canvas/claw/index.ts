import { route } from '../../../enc-contracts/api-route.js';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';
import { z } from 'zod';

// ── Canvases for Claw (/canvas/claw): create from markdown ──
// The rest of /canvas/claw (the whole canvas router) is not moved.

/** `/canvas/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * A canvas from markdown. `title` is encrypted (canvases.title is encrypted at rest; claw sends
   * it through the apps transit proxy, which encrypts it); no facts, the backend only stores it
   * and echoes it back. `markdown` becomes the canvas document in Y-Sweet, not a DB column, so it
   * stays plain. The backend requires the title and answers its own 400; claw-auth sends no markdown
   * and writes the content itself after this call.
   */
  create: {
    method: 'POST',
    path: '/create',
    body: z.object({
      title: unreadableString().optional(),
      markdown: z.string().optional(),
      visibility: z.string().optional(),
      channelId: z.string().nullish(),
      sdlcFolderId: z.string().nullish(),
    }),
    sourceToDerived: { title: {} },
    response: z.object({
      id: z.string(),
      title: unreadableString(),
      url: z.string(),
      visibility: z.enum(['PUBLIC', 'PRIVATE']),
      channelId: z.string().nullable(),
      viewAccessId: z.string(),
    }),
  },
});
