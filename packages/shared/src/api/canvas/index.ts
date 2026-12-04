import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';

// ─── Canvases (/canvas/...): dashboard login. ────────────────────────────────────────────
// Opening a canvas (its socket ticket and key), a canvas's labels, @mention notifications, a canvas made from markdown, and a file uploaded
// into a canvas (multipart). Claw's routes are `claw` (/canvas/claw/...).
//
// The query and bodies are open here (each field `unknown`): the controller checks them itself,
// in the order it always has (labels: after the canvas access check), with its own answers.

const canvasId = z.object({ canvasId: z.string() });

/** A canvas label; `createdAt` is epoch milliseconds. */
const canvasLabel = z.object({
  id: z.string(),
  canvasId: z.string(),
  name: z.string(),
  createdAt: z.number(),
});

/** `/canvas`: canvas labels, mentions, create and file upload. Key order is the mount order. */
export const canvas = route('/canvas', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /**
   * Opens a canvas's socket (`docId`; `createCanvas`: create it when missing; `migrate`: give a
   * migrating canvas its key): the Y-Sweet `ticket`, and `canvasContentKey` transit-encrypted to
   * the session (`null`: the canvas has no key). Checked by the handler, with its own answers.
   */
  open: {
    method: 'POST',
    path: '/open',
    // `title` is encrypted: canvases.title is encrypted at rest.
    body: z.object({
      docId: z.string().min(1),
      title: unreadableString().optional(),
      createCanvas: z.boolean().optional(),
      migrate: z.boolean().optional(),
      channelId: z.string().optional(),
      projectId: z.string().optional(),
      folderId: z.string().optional(),
    }),
    sourceToDerived: { title: {} },
    response: z.object({
      url: z.string(),
      docId: z.string(),
      authorization: z.string().optional(),
      ticket: z.string().optional(),
      canvasContentKey: z.string().nullable(),
      migrationEnabled: z.boolean(),
    }),
  },
  /** A canvas's `canvasContentKey` only (`docId`), for a caller who can view it. */
  key: {
    method: 'POST',
    path: '/key',
    body: z.object({ docId: z.string().min(1) }),
    response: z.object({ canvasContentKey: z.string().nullable() }),
  },
  /** Label names used on the workspace's canvases (`query` filters; `offset`/`limit` page, limit max 100, default 50). */
  labelSuggestions: {
    method: 'GET',
    path: '/labels/suggestions',
    query: z.object({ query: z.unknown().optional(), offset: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({ labels: z.array(z.string()), offset: z.number(), limit: z.number() }),
  },
  /** Labels of the canvases in `canvasIds` (comma-separated; up to 200), keyed by the id asked for. */
  labels: {
    method: 'GET',
    path: '/labels',
    query: z.object({ canvasIds: z.unknown().optional() }),
    response: z.object({ labels: z.record(z.string(), z.array(canvasLabel)) }),
  },
  /** Adds labels (`names`, 1 to 20) to a canvas the caller can edit; existing ones are returned as they are. */
  addLabels: {
    method: 'POST',
    path: '/:canvasId/labels',
    params: canvasId,
    body: z.object({ names: z.unknown().optional() }),
    response: z.object({ labels: z.array(canvasLabel) }),
  },
  /** Removes labels (`labelIds`, 1 to 20) from a canvas the caller can edit. */
  removeLabels: {
    method: 'DELETE',
    path: '/:canvasId/labels',
    params: canvasId,
    body: z.object({ labelIds: z.unknown().optional() }),
    response: z.object({ success: z.literal(true) }),
  },
  /** One @mention picked in a canvas or its comments: notifies the user or group members who can see the canvas. */
  mentions: {
    method: 'POST',
    path: '/:canvasId/mentions',
    params: canvasId,
    // Checked by the handler (its own 400 with zod's `flatten()`), before the access check.
    body: z.unknown(),
    // `skippedReason`: a direct comment mention of a user who cannot open the canvas (nobody notified).
    response: z.object({ success: z.literal(true), notified: z.number(), skippedReason: z.literal('no_canvas_access').optional() }),
  },
  /** A new canvas from `title` and `markdown`, owned by the caller (201). */
  create: {
    method: 'POST',
    path: '/create',
    body: z.object({
      title: z.unknown().optional(),
      markdown: z.unknown().optional(),
      visibility: z.unknown().optional(),
      channelId: z.unknown().optional(),
      sdlcFolderId: z.unknown().optional(),
    }),
    response: z.object({
      id: z.string(),
      title: z.string(),
      url: z.string(),
      visibility: z.enum(['PUBLIC', 'PRIVATE']),
      channelId: z.string().nullable(),
      viewAccessId: z.string(),
    }),
  },
  /**
   * A file (multipart field `file`) stored as an attachment of canvas `canvasId`; `width` and
   * `height` are the image/video size the client measured. The controller checks the fields
   * (and removes the stored file when it refuses).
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
});
