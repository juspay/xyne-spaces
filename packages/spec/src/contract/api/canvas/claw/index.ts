import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
// import { unreadableFile } from '../../../../core/unreadable-file.js'; (POST /canvas/claw/upload is commented out)
import { z } from 'zod';
import { clawPage, commaList, queryFlag } from '../../claw-query.js';
import { CanvasVisibility } from '../../../enums.js';

// ── Canvases for Claw (/canvas/claw): listing, create from markdown, uploads, labels, mentions ──
// The same logic as the dashboard's /canvas routes (CanvasController), with the Claw login. The
// list and count read with the caller's canvas ACL and workspace.

const canvasId = z.object({ canvasId: z.string() });

/** A canvas label. */
const canvasLabel = z.object({ id: z.string(), canvasId: z.string(), name: z.string(), createdAt: z.number() });

const id = z.string().min(1).max(64);

/** Which canvases: every filter given must match. */
const canvasFilters = {
  /** These canvases; with `ids` or `viewAccessIds` every match is answered (`limit` and `offset` do not apply). */
  ids: commaList(200).optional(),
  /** The canvases these view links open. */
  viewAccessIds: commaList(200).optional(),
  channelId: id.optional(),
  projectId: id.optional(),
  /** A folder's canvases; `none`: the ones in no folder. */
  folderId: id.optional(),
  visibility: z.enum(CanvasVisibility).optional(),
  createdBy: id.optional(),
  /** Canvases this user is an OWNER or EDITOR participant of. */
  editorId: id.optional(),
  /** Only the canvases the caller starred. */
  starred: queryFlag.optional(),
  updatedFrom: z.coerce.date().optional(),
  updatedTo: z.coerce.date().optional(),
};

/** A canvas as Claw lists it. */
const canvasRow = z.object({
  id: z.string(),
  /** A keyed canvas's blob is encrypted under this workspace's key. */
  workspaceId: z.string(),
  /** Sealed (Canvas.title). */
  title: unreadableString(),
  docType: z.string(),
  visibility: z.string(),
  channelId: z.string().nullable(),
  createdBy: z.string(),
  viewAccessId: z.string().nullable(),
  lastEditedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** `metadata.source`: what made a generated canvas (a call summary, an RCA, ...); null on a person's. */
  source: z.string().nullable(),
  /** The stored document (BlockNote JSON, or a keyed canvas's encrypted blob); only with `withContent=true`. */
  content: z.unknown().optional(),
});

/** An SDLC edit: the caller is checked by the SDLC rules, and the artifact or wiki records are kept. */
const sdlcScope = z.union([
  z.object({ artifact: z.literal(true) }),
  z.object({ wiki: z.object({ channelId: z.string().min(1), repoId: z.string().optional(), generationCommit: z.string().optional() }) }),
]);

/** `/canvas/claw`. Key order is the mount order: the literal paths before `/:canvasId/...`. */
export const claw = route('/claw', {
  /**
   * The canvases the caller can read that match, last updated first. `excludeSources` leaves out
   * generated canvases by `source`, checked over the 1000 latest matches.
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      ...canvasFilters,
      excludeSources: commaList(200).optional(),
      withContent: queryFlag.optional(),
      ...clawPage(200, 50, 10_000),
    }),
    response: z.object({ canvases: z.array(canvasRow) }),
  },
  /** How many canvases the caller can read match. */
  count: {
    method: 'GET',
    path: '/count',
    query: z.object(canvasFilters),
    response: z.object({ count: z.number() }),
  },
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
  // /**
   // * Multipart: one file `file`, and the text fields `canvasId` (required by the backend, which
   // * answers its own 400) and `width` / `height` (an image's or a video's size).
   // */
  // upload: {
    // method: 'POST',
    // path: '/upload',
    // body: z.object({
      // file: unreadableFile(),
      // canvasId: z.unknown().optional(),
      // width: z.unknown().optional(),
      // height: z.unknown().optional(),
    // }),
    // response: z.object({
      // attachmentId: z.string(),
      // fileName: z.string(),
      // fileSize: z.number(),
      // mimeType: z.string(),
      // thumbnailUrl: z.string().nullable(),
    // }),
  // },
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
  /** The canvas, or one version of it, as markdown; a keyed canvas's is sealed to the caller's Claw key. */
  content: {
    method: 'GET',
    path: '/:canvasId/content',
    params: canvasId,
    // `try` does nothing: a retry's own URL, since a tool call's record answers a repeated GET.
    query: z.object({ versionId: z.string().optional(), try: z.string().optional() }),
    response: z.object({ id: z.string(), title: unreadableString(), url: z.string(), markdown: z.string(), rev: z.number() }),
  },
  /**
   * Replaces the canvas's text, for a caller who can edit it. `markdown` is sealed; a canvas with no
   * key answers 409 CANVAS_NOT_KEYED and takes `plainMarkdown`. `baseRev`: only if the canvas is still at it.
   */
  write: {
    method: 'POST',
    path: '/:canvasId/write',
    params: canvasId,
    body: z.object({
      markdown: unreadableString().optional(),
      plainMarkdown: z.string().optional(),
      title: unreadableString().optional(),
      baseRev: z.number().int().min(0).optional(),
      sdlc: sdlcScope.optional(),
    }),
    sourceToDerived: { markdown: {}, title: {} },
    response: z.object({
      id: z.string(),
      title: unreadableString(),
      url: z.string(),
      artifact: z.object({ canvasId: z.string(), viewAccessId: z.string().optional(), url: z.string() }).optional(),
      /** false: the live doc has the edit, the row does not yet. */
      persisted: z.boolean().optional(),
    }),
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
