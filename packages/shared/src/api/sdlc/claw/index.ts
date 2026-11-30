import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import {
  archiveSdlcClawArtifactSchema,
  createSdlcArtifactTypeSchema,
  createSdlcClawLinkSchema,
  createSdlcClawTrackFolderSchema,
  listSdlcEntityLinksSchema,
  moveSdlcClawArtifactSchema,
  renameSdlcArtifactTypeSchema,
} from '../../../sdlc.js';

// ── SDLC hub tools for the Claw MCP (/sdlc/claw) ──
// An app caller acts for the user named in `x-xyne-acting-user-id`. Not moved: tracks (its
// description is encrypted, with facts) and the artifact writes (content).

const dateish = z.union([z.date(), z.string()]);
const ok = z.literal(true);

/** A hub id the controller requires itself, answering its own "channelId is required". */
const hubBody = z.object({ channelId: z.string().optional() });

/** An sdlc_entity_links row as created. */
const entityLink = z.object({
  id: z.string(),
  workspaceId: z.string(),
  repoId: z.string().nullable(),
  channelId: z.string(),
  channelConnectId: z.string().nullable(),
  sourceType: z.string(),
  sourceId: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  relationType: z.string(),
  createdBy: z.string(),
  createdAt: dateish,
});

const artifactType = z.object({ id: z.string(), name: z.string() });

/** `/sdlc/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  links: {
    method: 'POST',
    path: '/links',
    body: createSdlcClawLinkSchema,
    response: z.object({ success: ok, link: entityLink }),
  },
  entityLinksList: {
    method: 'POST',
    path: '/entity-links/list',
    body: listSdlcEntityLinksSchema,
    response: z.object({
      success: ok,
      links: z.array(
        z.object({
          linkId: z.string(),
          direction: z.enum(['OUTGOING', 'INCOMING']),
          relationType: z.string(),
          otherType: z.string(),
          otherId: z.string(),
          createdAt: dateish,
          otherName: z.string().nullable(),
        }),
      ),
    }),
  },
  repositoriesList: {
    method: 'POST',
    path: '/repositories/list',
    body: z.object({ channelId: z.string().optional(), query: z.string().optional(), limit: z.number().optional() }),
    response: z.object({
      success: ok,
      repositories: z.array(
        z.object({ repoId: z.string(), channelId: z.string(), name: z.string(), url: z.string(), baseBranch: z.string() }),
      ),
    }),
  },
  tracksList: {
    method: 'POST',
    path: '/tracks/list',
    body: hubBody,
    response: z.object({
      success: ok,
      tracks: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          description: z.string().nullable(),
          status: z.string(),
          createdAt: dateish,
          updatedAt: dateish,
          /** parentId is the track itself for a top-level folder. */
          folders: z.array(z.object({ id: z.string(), name: z.string(), parentId: z.string() })),
        }),
      ),
    }),
  },
  trackFolders: {
    method: 'POST',
    path: '/track-folders',
    body: createSdlcClawTrackFolderSchema,
    response: z.object({
      success: ok,
      folder: z.object({ id: z.string(), name: z.string(), trackId: z.string(), parentId: z.string() }),
    }),
  },
  artifactTypesList: {
    method: 'POST',
    path: '/artifact-types/list',
    body: hubBody,
    response: z.object({
      success: ok,
      artifactTypes: z.object({
        artifactTypes: z.array(z.object({ id: z.string(), name: z.string(), createdAt: dateish, canCreate: z.boolean() })),
        canWriteWiki: z.boolean(),
      }),
    }),
  },
  artifactTypes: {
    method: 'POST',
    path: '/artifact-types',
    body: createSdlcArtifactTypeSchema,
    response: z.object({ success: ok, artifactType }),
  },
  artifactTypeRename: {
    method: 'PATCH',
    path: '/artifact-types/:folderId',
    params: z.object({ folderId: z.string().min(1) }),
    // The folder is the address's; one in the body is ignored.
    body: renameSdlcArtifactTypeSchema.omit({ folderId: true }),
    response: z.object({ success: ok, artifactType }),
  },
  artifactsMove: {
    method: 'POST',
    path: '/artifacts/move',
    body: moveSdlcClawArtifactSchema,
    response: z.object({
      success: ok,
      artifact: z.object({ canvasId: z.string(), parentId: z.string().optional(), folderId: z.string().optional() }),
    }),
  },
  artifactsArchive: {
    method: 'POST',
    path: '/artifacts/archive',
    body: archiveSdlcClawArtifactSchema,
    response: z.object({ success: ok, artifact: z.object({ canvasId: z.string(), archived: z.boolean() }) }),
  },
});
