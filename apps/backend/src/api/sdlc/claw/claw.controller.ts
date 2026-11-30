import { api, sdlcRepoIds } from '@xyne/shared';
import type { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { SdlcHubService } from '@/sdlc';
import { sdlcClawActor } from '@/sdlc/clawActor';

// ─── SDLC hub tools for the Claw MCP (/sdlc/claw/...) ───────────────────────────
// Refusals are SdlcHubService's AppErrors, answered by the app's errorHandler as before
// (`{ success: false, error, timestamp }`); a bad body is answered in the same shape, with the
// first issue, as zodErrorToAppError did.

const sdlcHub = new SdlcHubService();

const invalidRequest = (issues: z.core.$ZodIssue[]) => {
  const issue = issues[0];
  const location = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return new ContractError(400, {
    success: false,
    error: `${location}${issue?.message ?? 'Invalid request'}`,
    timestamp: new Date().toISOString(),
  });
};

/** The hub id the list routes require, refused as the untyped routes did. */
function requireChannelId(channelId: string | undefined): string {
  if (!channelId) throw new AppError('channelId is required', 400);
  return channelId;
}

/** POST /sdlc/claw/links */
export const sdlcClawLink = controller(api.sdlc.claw.links, { invalidRequest }, async ({ body, user, headers }, reply) => {
  const { repoId, repoIds, channelId, ...linkInput } = body;
  const namedRepoId = sdlcRepoIds({ repoId, repoIds })[0] ?? null;
  if (!channelId && !namedRepoId) throw new AppError('channelId is required', 400);
  const link = await sdlcHub.linkContext(await sdlcClawActor(user, headers), channelId ? null : namedRepoId, linkInput, channelId);
  reply.status(201);
  return { success: true as const, link };
});

/** POST /sdlc/claw/entity-links/list */
export const sdlcClawEntityLinks = controller(api.sdlc.claw.entityLinksList, { invalidRequest }, async ({ body, user, headers }) => {
  const links = await sdlcHub.listEntityLinks(await sdlcClawActor(user, headers), body);
  return { success: true as const, links };
});

/** POST /sdlc/claw/repositories/list */
export const sdlcClawRepositories = controller(api.sdlc.claw.repositoriesList, { invalidRequest }, async ({ body, user, headers }) => {
  const repositories = await sdlcHub.listRepositoryRunContexts(
    await sdlcClawActor(user, headers),
    body.query ?? '',
    Number.isFinite(body.limit) ? (body.limit as number) : 20,
    body.channelId || undefined,
  );
  return { success: true as const, repositories };
});

/** POST /sdlc/claw/tracks/list */
export const sdlcClawTracks = controller(api.sdlc.claw.tracksList, { invalidRequest }, async ({ body, user, headers }) => {
  const channelId = requireChannelId(body.channelId);
  const tracks = await sdlcHub.listTracks(await sdlcClawActor(user, headers), channelId);
  return { success: true as const, tracks };
});

/** POST /sdlc/claw/track-folders */
export const sdlcClawTrackFolder = controller(api.sdlc.claw.trackFolders, { invalidRequest }, async ({ body, user, headers }, reply) => {
  const folder = await sdlcHub.createTrackFolderFromClaw(await sdlcClawActor(user, headers), body);
  reply.status(201);
  return { success: true as const, folder };
});

/** POST /sdlc/claw/artifact-types/list */
export const sdlcClawArtifactTypes = controller(api.sdlc.claw.artifactTypesList, { invalidRequest }, async ({ body, user, headers }) => {
  const channelId = requireChannelId(body.channelId);
  const artifactTypes = await sdlcHub.listArtifactTypes(await sdlcClawActor(user, headers), channelId);
  return { success: true as const, artifactTypes };
});

/** POST /sdlc/claw/artifact-types */
export const sdlcClawCreateArtifactType = controller(api.sdlc.claw.artifactTypes, { invalidRequest }, async ({ body, user, headers }, reply) => {
  const artifactType = await sdlcHub.createArtifactType(await sdlcClawActor(user, headers), body.channelId, body.name);
  reply.status(201);
  return { success: true as const, artifactType };
});

/** PATCH /sdlc/claw/artifact-types/:folderId */
export const sdlcClawRenameArtifactType = controller(
  api.sdlc.claw.artifactTypeRename,
  { invalidRequest },
  async ({ params, body, user, headers }) => {
    const artifactType = await sdlcHub.renameArtifactType(
      await sdlcClawActor(user, headers),
      body.channelId,
      params.folderId,
      body.name,
    );
    return { success: true as const, artifactType };
  },
);

/** POST /sdlc/claw/artifacts/move */
export const sdlcClawMoveArtifact = controller(api.sdlc.claw.artifactsMove, { invalidRequest }, async ({ body, user, headers }) => {
  const artifact = await sdlcHub.moveArtifactFromClaw(await sdlcClawActor(user, headers), body);
  return { success: true as const, artifact };
});

/** POST /sdlc/claw/artifacts/archive */
export const sdlcClawArchiveArtifact = controller(api.sdlc.claw.artifactsArchive, { invalidRequest }, async ({ body, user, headers }) => {
  const artifact = await sdlcHub.archiveArtifactFromClaw(await sdlcClawActor(user, headers), body);
  return { success: true as const, artifact };
});
