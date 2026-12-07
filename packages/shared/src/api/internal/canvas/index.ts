import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';

// ─── Internal canvas read/update (/internal/canvas/...): S2S key (Claw's MCP tools), acting ─────
// ─── for the user named by `x-user-id`. The body is open: the controller checks it itself. ─────

const canvasId = z.object({ canvasId: z.string() });

/** `/internal/canvas`: a canvas's content as Markdown. Key order is the mount order. */
export const canvas = route('/canvas', {
  /** The canvas as Markdown, when the acting user can view it. */
  read: {
    method: 'GET',
    path: '/view/:canvasId',
    params: canvasId,
    // `title` is sealed (Canvas.title): opened as the answer goes out.
    response: z.object({ id: z.string(), title: unreadableString(), markdown: z.string(), url: z.string() }),
  },
  /** Replaces the canvas's content with `markdown`, when the acting user can edit it. */
  update: {
    method: 'PATCH',
    path: '/view/:canvasId',
    params: canvasId,
    body: z.unknown(),
    response: z.object({ id: z.string(), title: unreadableString(), url: z.string() }),
  },
});
