import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import {
  archiveSdlcClawArtifactSchema,
  createSdlcArtifactTypeSchema,
  createSdlcClawDocumentSchema,
  createSdlcClawLinkSchema,
  createSdlcClawTrackFolderSchema,
  createSdlcTrackSchema,
  editSdlcClawArtifactSectionSchema,
  listSdlcEntityLinksSchema,
  moveSdlcClawArtifactSchema,
  updateSdlcClawArtifactSchema,
} from '../../../types.js';

// ── SDLC hub writes for the dashboard's SDLC screen and Claw (/sdlc/claw) ──
// Session login only (Claw calls these as the user; an APP/AGENT user names the initiating
// user in x-xyne-acting-user-id). The answers carry SdlcHubService's rows as they are: the
// entities below are open records so no field the service returns is dropped.

/** A row as SdlcHubService returns it (a link, track, folder, artifact type or artifact), sent as it is. */
const row = z.unknown();

/** A body field the controller reads leniently or checks itself. */
const anyField = z.unknown().optional();

/**
 * A track as the hub service answers it; its other fields pass through. Its description is stored
 * sealed, so it is `unreadableString()` and the framework opens it.
 */
const track = z.looseObject({ description: unreadableString().nullable().optional() });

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
});
