import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';

// ── Canvases for Claw (/canvas/claw): create from markdown, uploads, labels, mentions ──
// The same logic as the dashboard's /canvas routes (CanvasController), with the Claw login.

const canvasId = z.object({ canvasId: z.string() });

/** A canvas label. */
const canvasLabel = z.object({ id: z.string(), canvasId: z.string(), name: z.string(), createdAt: z.number() });

/** `/canvas/claw`. Key order is the mount order: the literal paths before `/:canvasId/...`. */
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
  /**
   * Multipart: one file `file`, and the text fields `canvasId` (required by the backend, which
   * answers its own 400) and `width` / `height` (an image's or a video's size).
   */
  upload: {
    method: 'POST',
    path: '/upload',
    body: z.object({
      canvasId: z.unknown().optional(),
      width: z.unknown().optional(),
      height: z.unknown().optional(),
    }),
    response: z.object({
      attachmentId: z.string(),
      fileName: z.string(),
      fileSize: z.number(),
      mimeType: z.string(),
      thumbnailUrl: z.string().nullable(),
    }),
  },
  /** The workspace's label names, `query` a prefix; `offset` and `limit` (at most 100, default 50) are read leniently. */
  labelSuggestions: {
    method: 'GET',
    path: '/labels/suggestions',
    query: z.object({
      query: z.unknown().optional(),
      offset: z.unknown().optional(),
      limit: z.unknown().optional(),
    }),
    response: z.object({ labels: z.array(z.string()), offset: z.number(), limit: z.number() }),
  },
  /** The labels of the canvases the caller may view, keyed by the ids asked for (`canvasIds`, comma-separated, required by the backend). */
  labels: {
    method: 'GET',
    path: '/labels',
    query: z.object({ canvasIds: z.unknown().optional() }),
    response: z.object({ labels: z.record(z.string(), z.array(canvasLabel)) }),
  },
  /** Body `{ names: string[] }` (1-20, each 1-64 chars), checked by the backend after the access check. */
  addLabels: {
    method: 'POST',
    path: '/:canvasId/labels',
    params: canvasId,
    body: z.object({ names: z.unknown().optional() }),
    response: z.object({ labels: z.array(canvasLabel) }),
  },
  /** Body `{ labelIds: string[] }` (1-20), checked by the backend after the access check. */
  removeLabels: {
    method: 'DELETE',
    path: '/:canvasId/labels',
    params: canvasId,
    body: z.object({ labelIds: z.unknown().optional() }),
    response: z.object({ success: z.literal(true) }),
  },
  /**
   * One mention's notifications. Body `{ mentionType: 'user' | 'group', mentionId, blockId,
   * commentThreadId?, canvasTitle?, mentionContext?: 'canvas' | 'comment', slackUrl? }`, checked
   * by the backend, which answers its own 400.
   */
  mentions: {
    method: 'POST',
    path: '/:canvasId/mentions',
    params: canvasId,
    body: z.object({
      mentionType: z.unknown().optional(),
      mentionId: z.unknown().optional(),
      blockId: z.unknown().optional(),
      commentThreadId: z.unknown().optional(),
      canvasTitle: z.unknown().optional(),
      mentionContext: z.unknown().optional(),
      slackUrl: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      notified: z.number(),
      skippedReason: z.literal('no_canvas_access').optional(),
    }),
  },
});
