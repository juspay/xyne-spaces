import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { canvasBlobSchema } from '../../../mutators.js';

// ─── Internal canvas read/update (/internal/canvas/...): claw-auth's service assertion, acting ──
// ─── for the user named by `x-user-id`. ─────

const canvasId = z.object({ canvasId: z.string() });

/** A keyed canvas's DB JSON (CanvasBlob): ciphertext, opened only by claw-auth. */
const canvasBlob = canvasBlobSchema;

/** Who acts (`as=creator`: the canvas creator, else `x-user-id`) and under which SDLC rules. */
const contentQuery = z.object({
  as: z.literal('creator').optional(),
  sdlc: z.enum(['artifact', 'wiki']).optional(),
  channelId: z.string().optional(),
  repoId: z.string().optional(),
});

/** claw-auth's edit body. `content` is ciphertext (keyed) or blocks (legacy). */
const writeBody = z.object({
  update: z.string().min(1),
  content: z.union([canvasBlob, z.array(z.record(z.string(), z.json()))]),
  title: z.string().optional(),
  markdown: z.string().optional(),
  sdlc: z
    .union([
      z.object({ artifact: z.literal(true) }),
      z.object({
        wiki: z.object({
          channelId: z.string().min(1),
          workspaceId: z.string().optional(),
          repoId: z.string().optional(),
          generationCommit: z.string().optional(),
        }),
      }),
    ])
    .optional(),
  baseRev: z.number().int().min(0).optional(),
});

/** `/internal/canvas`: a canvas's content as Markdown, and keyed content for claw-auth. Key order is the mount order. */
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
  /**
   * The DB JSON: `content` ciphertext (keyed) or `null` with `markdown` (legacy); `versionId` reads a
   * version; `forEdit=1` checks edit access and adds the Y-Sweet `state` (base64). Keyed canvases only
   * open in claw-auth.
   */
  content: {
    method: 'GET',
    path: '/:canvasId/content',
    params: canvasId,
    query: contentQuery.extend({ forEdit: z.literal('1').optional(), versionId: z.string().optional() }),
    response: z.object({
      id: z.string(),
      workspaceId: z.string(),
      // `title` is sealed (Canvas.title): opened as the answer goes out.
      title: unreadableString(),
      url: z.string(),
      // a string: the blob as JSON, sealed to the caller's Claw lane; `rev` beside it, for a write's baseRev.
      content: z.union([canvasBlob, z.string()]).nullable(),
      rev: z.number().optional(),
      markdown: z.string().optional(),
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
    query: z.object({ as: z.literal('creator').optional() }),
    body: writeBody,
    response: z.object({
      id: z.string(),
      title: unreadableString(),
      url: z.string(),
      artifact: z.object({ canvasId: z.string(), viewAccessId: z.string().optional(), url: z.string() }).optional(),
      /** false: the live doc has the edit, the DB copy does not yet. */
      persisted: z.boolean().optional(),
    }),
  },
});
