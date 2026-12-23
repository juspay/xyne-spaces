import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import {
  archiveSdlcClawArtifactSchema,
  createSdlcArtifactTypeSchema,
  createSdlcClawDocumentSchema,
  createSdlcClawLinkSchema,
  createSdlcClawTrackFolderSchema,
  createSdlcPullRequestSchema,
  createSdlcTrackSchema,
  editSdlcClawArtifactSectionSchema,
  listSdlcEntityLinksSchema,
  listSdlcWikiPagesSchema,
  moveSdlcClawArtifactSchema,
  updateSdlcClawArtifactSchema,
  writeSdlcWikiPageSchema,
} from '../../../types.js';

// ── SDLC hubs for the dashboard's SDLC screen and Claw (/sdlc/claw) ──
// Session login, or Claw calling as the user (/internal/claw/user/sdlc). The answers carry SdlcHubService's rows as they are: the
// entities below are open records so no field the service returns is dropped.

/** A row as SdlcHubService returns it (a link, track, folder, artifact type or artifact), sent as it is. */
const row = z.unknown();

/** A body field the controller reads leniently or checks itself. */
const anyField = z.unknown().optional();

/** A track as the hub service answers it; its fields pass through. */
const track = z.looseObject({ description: z.string().nullable().optional() });

/** The artifact a read or a version list is about. `title` is the canvas's, sealed. */
const artifact = z.object({ canvasId: z.string(), title: unreadableString(), artifactKind: z.enum(['WIKI', 'ARTIFACT']) });

const wikiPage = z.object({
  canvasId: z.string(),
  title: unreadableString(),
  folderPath: z.string(),
  archived: z.boolean(),
  lastCommitSha: z.string().nullable(),
  updatedAt: z.string(),
});

const artifactCanvasId = z.string().trim().min(1).max(256);

/**
 * `/sdlc/claw`. Key order is the mount order: literal paths before `:param` ones.
 * A bad body answers errorHandler's 400 naming the first bad field ("channelId: ...").
 */
export const claw = route('/claw', {
  createLink: {
    method: 'POST',
    path: '/links',
    // A channelId or a repository is required too; the controller answers that one.
    body: createSdlcClawLinkSchema,
    response: z.object({ success: z.literal(true), link: row }),
  },
  /** The links of one entity, both directions; `otherName` can be a sealed title (a canvas, a call). */
  listEntityLinks: {
    method: 'POST',
    path: '/entity-links/list',
    body: listSdlcEntityLinksSchema,
    response: z.object({
      success: z.literal(true),
      links: z.array(z.looseObject({ otherName: unreadableString().nullable() })),
    }),
  },
  listRepositories: {
    method: 'POST',
    path: '/repositories/list',
    // Read leniently by the controller: { query?: string, limit?: number, channelId?: string }.
    body: z.object({ query: anyField, limit: anyField, channelId: anyField }),
    response: z.object({ success: z.literal(true), repositories: z.array(row) }),
  },
  listTracks: {
    method: 'POST',
    path: '/tracks/list',
    // Read leniently by the controller: { channelId: string }, its own "channelId is required".
    body: z.looseObject({ channelId: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), tracks: z.array(track) }),
  },
  createTrack: {
    method: 'POST',
    path: '/tracks',
    body: createSdlcTrackSchema,
    response: z.object({ success: z.literal(true), track }),
  },
  createTrackFolder: {
    method: 'POST',
    path: '/track-folders',
    body: createSdlcClawTrackFolderSchema,
    response: z.object({ success: z.literal(true), folder: row }),
  },
  listArtifactTypes: {
    method: 'POST',
    path: '/artifact-types/list',
    // Read leniently by the controller: { channelId: string }, its own "channelId is required".
    body: z.object({ channelId: anyField }),
    // { artifactTypes: [...], canWriteWiki }, as SdlcHubService.listArtifactTypes returns it.
    response: z.object({ success: z.literal(true), artifactTypes: row }),
  },
  createArtifactType: {
    method: 'POST',
    path: '/artifact-types',
    body: createSdlcArtifactTypeSchema,
    response: z.object({ success: z.literal(true), artifactType: row }),
  },
  renameArtifactType: {
    method: 'PATCH',
    path: '/artifact-types/:folderId',
    params: z.object({ folderId: z.string() }),
    // renameSdlcArtifactTypeSchema without folderId; the controller checks it with the path's
    // folderId merged in, as one object, so a bad body answers as it always has.
    body: z.object({ channelId: anyField, name: anyField, repoId: anyField }),
    response: z.object({ success: z.literal(true), artifactType: row }),
  },
  createArtifact: {
    method: 'POST',
    path: '/artifacts',
    body: createSdlcClawDocumentSchema,
    response: z.object({ success: z.literal(true), artifact: row }),
  },
  updateArtifact: {
    method: 'POST',
    path: '/artifacts/update',
    body: updateSdlcClawArtifactSchema,
    response: z.object({ success: z.literal(true), artifact: row }),
  },
  editArtifactSection: {
    method: 'POST',
    path: '/artifacts/section',
    body: editSdlcClawArtifactSectionSchema,
    response: z.object({ success: z.literal(true), artifact: row }),
  },
  moveArtifact: {
    method: 'POST',
    path: '/artifacts/move',
    body: moveSdlcClawArtifactSchema,
    response: z.object({ success: z.literal(true), artifact: row }),
  },
  archiveArtifact: {
    method: 'POST',
    path: '/artifacts/archive',
    body: archiveSdlcClawArtifactSchema,
    response: z.object({ success: z.literal(true), artifact: row }),
  },
  /** A hub's artifacts without their text. Wiki pages are listed by listWikiPages. */
  listArtifacts: {
    method: 'POST',
    path: '/artifacts/list',
    body: z.object({
      channelId: z.string().trim().min(1),
      artifactTypeId: z.string().trim().min(1).optional(),
      trackId: z.string().trim().min(1).optional(),
      trackFolderId: z.string().trim().min(1).optional(),
      includeArchived: z.boolean().optional(),
    }),
    response: z.object({ success: z.literal(true), artifacts: z.array(z.looseObject({ canvasId: z.string(), title: unreadableString() })) }),
  },
  /**
   * One artifact or Wiki page, or its `versionId`. `markdown` is null when the canvas is encrypted:
   * GET /canvas/claw/:canvasId/content answers that text.
   */
  readArtifact: {
    method: 'POST',
    path: '/artifacts/read',
    body: z.object({ canvasId: artifactCanvasId, versionId: z.string().trim().min(1).optional() }),
    response: z.object({
      success: z.literal(true),
      artifact,
      markdown: z.string().nullable().optional(),
      contentHash: z.string().optional(),
      version: z.looseObject({ versionId: z.string(), markdown: z.string().nullable() }).optional(),
    }),
  },
  /** An artifact's versions without their text, newest first. */
  listArtifactVersions: {
    method: 'POST',
    path: '/artifacts/versions/list',
    body: z.object({
      canvasId: artifactCanvasId,
      cursor: z.string().trim().min(1).optional(),
      limit: z.number().int().min(1).max(25).default(10),
    }),
    response: z.object({
      success: z.literal(true),
      artifact,
      versions: z.array(row),
      hasMore: z.boolean(),
      nextCursor: z.string().nullable(),
    }),
  },
  /** The pages of a repository's Wiki, or of the Hub Wiki when `repoId` is absent. */
  listWikiPages: {
    method: 'POST',
    path: '/wiki-pages/list',
    body: listSdlcWikiPagesSchema,
    response: z.object({ success: z.literal(true), pages: z.array(wikiPage) }),
  },
  /** One change to a Wiki page (create, update, a section edit, move), for a hub admin. */
  writeWikiPage: {
    method: 'POST',
    path: '/wiki-pages',
    body: writeSdlcWikiPageSchema,
    response: z.object({ success: z.literal(true), page: wikiPage }),
  },
  /** Opens a pull request with the repository's own credential (201), for a member of one of its hubs. */
  createPullRequest: {
    method: 'POST',
    path: '/pull-requests',
    body: createSdlcPullRequestSchema,
    response: z.object({ success: z.literal(true), pullRequest: row }),
  },
});
