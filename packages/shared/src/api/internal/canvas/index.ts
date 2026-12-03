import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import type { CanvasBlob } from '../../../crypto/canvasBlob.js';

// ─── Internal canvas read/update (/internal/canvas/...): S2S key (Claw's MCP tools), acting ─────
// ─── for the user named by `x-user-id`. The body is open: the controller checks it itself. ─────

const canvasId = z.object({ canvasId: z.string() });

/** A keyed canvas's DB JSON (CanvasBlob): ciphertext, opened only by claw-auth. */
const canvasBlob: z.ZodType<CanvasBlob> = z.object({
  _enc: z.literal('v1'),
  keyVersion: z.number(),
  data: z.string(),
  stateHash: z.string().optional(),
  contentHash: z.string().optional(),
  apply: z.literal('markdown').optional(),
  rev: z.number().optional(),
});

/** Who acts (`as=creator`: the canvas creator, else `x-user-id`) and under which SDLC rules. */
const contentQuery = z.object({
  as: z.unknown().optional(),
  sdlc: z.unknown().optional(),
  channelId: z.unknown().optional(),
  repoId: z.unknown().optional(),
});

/** `/internal/canvas`: a canvas's content as Markdown, and keyed content for claw-auth. Key order is the mount order. */
export const canvas = route('/canvas', {
  /** The canvas as Markdown, when the acting user can view it. */
  read: {
    method: 'GET',
    path: '/view/:canvasId',
    params: canvasId,
    response: z.object({ id: z.string(), title: z.string(), markdown: z.string(), url: z.string() }),
  },
  /** Replaces the canvas's content with `markdown`, when the acting user can edit it. */
  update: {
    method: 'PATCH',
    path: '/view/:canvasId',
    params: canvasId,
    body: z.unknown(),
    response: z.object({ id: z.string(), title: z.string(), url: z.string() }),
  },
  /**
   * The DB JSON: `content` ciphertext (keyed) or `null` with `markdown` (legacy); `versionId` reads a
   * version; `forEdit=1` checks edit access and adds the Y-Sweet `state` (base64). Keyed canvases only
   * open in claw-auth.
   */
  content: {
    method: 'GET',
    path: '/:canvasId/content',
    params: canvasId,
    query: contentQuery.extend({ forEdit: z.unknown().optional(), versionId: z.unknown().optional() }),
    response: z.object({
      id: z.string(),
      workspaceId: z.string(),
      title: z.string(),
      url: z.string(),
      content: canvasBlob.nullable(),
      markdown: z.string().optional(),
      migrating: z.literal(true).optional(),
      state: z.string().optional(),
    }),
  },
  /**
   * claw-auth's edit: `update` (base64 Yjs) into Y-Sweet, then `content` (ciphertext when keyed, else
   * blocks) into the DB at `baseRev`; `sdlc` routes it through the artifact or wiki store.
   */
  write: {
    method: 'POST',
    path: '/:canvasId/write',
    params: canvasId,
    query: z.object({ as: z.unknown().optional() }),
    body: z.unknown(),
    response: z.object({ id: z.string(), title: z.string(), url: z.string(), artifact: z.record(z.string(), z.unknown()).optional() }),
  },
});
