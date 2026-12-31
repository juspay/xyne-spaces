import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { canvasStoredContentSchema } from '../../mutators.js';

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
      /** the `_migrating` marker's state vector at ticket time; null when the row is not a marker. */
      legacySv: z.string().nullable().optional(),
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
  /**
   * Saves a version of a canvas the caller can edit. A keyed canvas sends its sealed blob (with
   * `contentHash`), or nothing: the server seals the live doc. An unkeyed one sends blocks and
   * `contentHash`. `id` is the saved row: the existing one when the same content is already saved.
   */
  saveVersion: {
    method: 'POST',
    path: '/:canvasId/versions',
    params: canvasId,
    body: z.object({
      // the GCS object name: {canvasId}/{id}.json
      id: z.string().uuid(),
      name: z.string().min(1).max(120),
      content: canvasStoredContentSchema.optional(),
      contentHash: z.string().min(1).optional(),
    }),
    response: z.object({ id: z.string() }),
  },
  /**
   * A version's content, for a caller who can view the canvas: its blob (a string: the blob as JSON, sealed to the
   * caller's transit key), or blocks for an unkeyed canvas.
   */
  versionContent: {
    method: 'GET',
    path: '/:canvasId/versions/:versionId/content',
    params: z.object({ canvasId: z.string(), versionId: z.string() }),
    response: z.object({ content: z.union([z.string(), canvasStoredContentSchema]) }),
  },
  /** Label names used on the workspace's canvases (`query` filters; `offset`/`limit` page, limit max 100, default 50). */
  labelSuggestions: {
    method: 'GET',
    path: '/labels/suggestions',
    query: z.object({ query: z.unknown().optional(), offset: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({ labels: z.array(z.string()), offset: z.number(), limit: z.number() }),
  },
  /** `labelSuggestions` with its params in the body, so the words never land in a URL. */
  labelSuggestionsByBody: {
    method: 'POST',
    path: '/labels/suggestions',
    body: z.object({ query: z.unknown().optional(), offset: z.unknown().optional(), limit: z.unknown().optional() }),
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
    // Each field checked by the handler (its own 400 with zod's `flatten()`), before the access check.
    body: z.object({
      mentionType: z.unknown().optional(),
      mentionId: z.unknown().optional(),
      blockId: z.unknown().optional(),
      commentThreadId: z.unknown().optional(),
      mentionContext: z.unknown().optional(),
      slackUrl: z.unknown().optional(),
    }),
    // `skippedReason`: a direct comment mention of a user who cannot open the canvas (nobody notified).
    response: z.object({ success: z.literal(true), notified: z.number(), skippedReason: z.literal('no_canvas_access').optional() }),
  },
  /**
   * The canvas's content as Markdown, when the caller can view it (the SDK's
   * GET /canvases/:canvasId/markdown). `title` is sealed (Canvas.title).
   */
  markdown: {
    method: 'GET',
    path: '/:canvasId/markdown',
    params: canvasId,
    // a keyed canvas, to a session with a transit key: its content blob and its key sealed to that key.
    response: z.object({
      id: z.string(),
      title: unreadableString(),
      url: z.string(),
      markdown: z.string().optional(),
      content: z.record(z.string(), z.unknown()).optional(),
      canvasContentKey: z.string().optional(),
    }),
  },
  /**
   * Replaces the canvas's content with `markdown`, when the caller can edit it (the SDK's PATCH); a
   * keyed canvas takes `content` (the sealed blob) on `baseRev` instead. The controller checks the body.
   */
  updateMarkdown: {
    method: 'PATCH',
    path: '/:canvasId/markdown',
    params: canvasId,
    body: z.object({
      markdown: z.unknown().optional(),
      content: z.unknown().optional(),
      baseRev: z.unknown().optional(),
    }),
    response: z.object({ id: z.string(), title: unreadableString(), url: z.string() }),
  },
  /** A new canvas from `title` and `markdown`, owned by the caller (201). `title` is an UnreadableString: the handler checks it is not empty on facts. */
  create: {
    method: 'POST',
    path: '/create',
    body: z.object({
      title: unreadableString().optional(),
      markdown: z.unknown().optional(),
      visibility: z.unknown().optional(),
      channelId: z.unknown().optional(),
      sdlcFolderId: z.unknown().optional(),
    }),
    sourceToDerived: { title: { textIsEmpty: derive.textIsEmpty } },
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
