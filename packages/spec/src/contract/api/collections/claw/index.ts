import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { accessibleAnswer, accessibleQuery } from '../accessible.js';

// ── The knowledge base for a Claw agent's own bot (/collections/claw) ──
// The dashboard's GET /collections/accessible and GET /collections/items/:itemId/download, behind
// the agent's app token instead of a user's login. The controllers are shared and answer for the
// caller, here the agent's bot, so the agent reads only what its bot can read.

/** `/collections/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /** Root collections the bot can access; `includeItems=1|true` adds the folder/file trees. */
  accessible: {
    method: 'GET',
    path: '/accessible',
    query: accessibleQuery,
    response: accessibleAnswer,
  },
  /** The latest version's bytes, as an attachment, when the bot can access the file's collection. */
  download: {
    method: 'GET',
    path: '/items/:itemId/download',
    params: z.object({ itemId: z.string() }),
    response: z.never(),
    file: true,
  },
});
