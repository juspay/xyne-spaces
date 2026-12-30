import { renameSdlcArtifactTypeSchema, sdlcRepoIds } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import { ZodError, type z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import { SdlcHubService, type SdlcActor } from '@/sdlc';
import { SdlcArtifactVersionStore } from '@/sdlc/SdlcArtifactVersionStore';
import { sdlcVcs } from '@/sdlc/vcs';
import { sdlcWikiPageStore } from '@/sdlc/wiki/SdlcWikiPageStore';
import type { AuthenticatedUser } from '@/types/express';

// ─── SDLC hubs for Claw (/sdlc/claw/...) ───────────────────────────────────────────
// The dashboard's SDLC screen (session login), and Claw calling as the user (auth/core/logins/clawUser.ts).
// Both act as the user the login names.
// Refusals answer errorHandler's { success: false, error, timestamp }: an AppError thrown here
// reaches it, and a bad body is answered in the same shape.

const sdlcHub = new SdlcHubService();
const artifactStore = new SdlcArtifactVersionStore();

/** A bad body: a 400 naming the first bad field ("markdown: Required"), as zodErrorToAppError answers it. */
const invalidRequest = (issues: z.core.$ZodIssue[]) => {
  const issue = issues[0];
  const location = issue?.path.length ? `${issue.path.join('.')}: ` : '';
  return new ContractError(400, {
    success: false,
    error: `${location}${issue?.message ?? 'Invalid request'}`,
    timestamp: new Date().toISOString(),
  });
};

/** A bad agent input is the caller's mistake: a 400 the model can read, not a 500. */
async function clientErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw error instanceof ZodError ? zodErrorToAppError(error) : error;
  }
}

/** A lenient body's channelId: a non-empty string, else undefined. */
function channelIdFrom(body: unknown): string | undefined {
  const value = (body as { channelId?: unknown } | null | undefined)?.channelId;
  return typeof value === 'string' && value ? value : undefined;
}

/** The caller, as its login names it. */
function callerOf(user: AuthenticatedUser | undefined): SdlcActor {
  if (!user?.id || !user.workspaceId) throw new AppError('Unauthorized', 401);
  return { userId: user.id, workspaceId: user.workspaceId };
}

/** POST /sdlc/claw/links */
export const sdlcClawCreateLink = controller(api.sdlc.claw.createLink, { invalidRequest }, async ({ body, user }, reply) =>
  clientErrors(async () => {
    const { repoId, repoIds, channelId, ...linkInput } = body;
    const namedRepoId = sdlcRepoIds({ repoId, repoIds })[0] ?? null;
    if (!channelId && !namedRepoId) {
      throw new AppError('channelId is required', 400);
    }
    const link = await sdlcHub.linkContext(callerOf(user), channelId ? null : namedRepoId, linkInput, channelId);
    reply.status(201);
    return { success: true as const, link };
  }),
);

/** POST /sdlc/claw/entity-links/list. `otherName` is plain (a ticket, a channel) or a sealed title (a canvas, a call). */
export const sdlcClawListEntityLinks = controller(api.sdlc.claw.listEntityLinks, { invalidRequest, encryptAnswer: true }, async ({ body, user }) =>
  clientErrors(async () => {
    const links = await sdlcHub.listEntityLinks(callerOf(user), body);
    return {
      success: true as const,
      // One marked field carries every kind of name, so the plain ones are boxed too.
      links: links.map((link) => ({
        ...link,
        otherName: typeof link.otherName === 'string' ? UnreadableString.make(link.otherName) : link.otherName,
      })),
    };
  }),
);

/** POST /sdlc/claw/repositories/list */
export const sdlcClawListRepositories = controller(api.sdlc.claw.listRepositories, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const input = body as { query?: unknown; limit?: unknown } | null | undefined;
    const query = typeof input?.query === 'string' ? input.query : '';
    const requestedLimit = Number(input?.limit);
    const repositories = await sdlcHub.listRepositoryRunContexts(
      callerOf(user),
      query,
      Number.isFinite(requestedLimit) ? requestedLimit : 20,
      channelIdFrom(body),
    );
    return { success: true as const, repositories };
  }),
);

/** POST /sdlc/claw/tracks/list */
export const sdlcClawListTracks = controller(api.sdlc.claw.listTracks, { invalidRequest, encryptAnswer: true }, async ({ body, user }) =>
  clientErrors(async () => {
    const channelId = channelIdFrom(body);
    if (!channelId) throw new AppError('channelId is required', 400);
    const tracks = await sdlcHub.listTracks(callerOf(user), channelId);
    return { success: true as const, tracks };
  }),
);

/** POST /sdlc/claw/tracks */
export const sdlcClawCreateTrack = controller(api.sdlc.claw.createTrack, { invalidRequest, encryptAnswer: true }, async ({ body, user }, reply) =>
  clientErrors(async () => {
    const track = await sdlcHub.createTrack(callerOf(user), body);
    reply.status(201);
    return { success: true as const, track };
  }),
);

/** POST /sdlc/claw/track-folders */
export const sdlcClawCreateTrackFolder = controller(api.sdlc.claw.createTrackFolder, { invalidRequest }, async ({ body, user }, reply) =>
  clientErrors(async () => {
    const folder = await sdlcHub.createTrackFolderFromClaw(callerOf(user), body);
    reply.status(201);
    return { success: true as const, folder };
  }),
);

/** POST /sdlc/claw/artifact-types/list */
export const sdlcClawListArtifactTypes = controller(api.sdlc.claw.listArtifactTypes, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const channelId = channelIdFrom(body);
    if (!channelId) throw new AppError('channelId is required', 400);
    const artifactTypes = await sdlcHub.listArtifactTypes(callerOf(user), channelId);
    return { success: true as const, artifactTypes };
  }),
);

/** POST /sdlc/claw/artifact-types */
export const sdlcClawCreateArtifactType = controller(api.sdlc.claw.createArtifactType, { invalidRequest }, async ({ body, user }, reply) =>
  clientErrors(async () => {
    const artifactType = await sdlcHub.createArtifactType(callerOf(user), body.channelId, body.name);
    reply.status(201);
    return { success: true as const, artifactType };
  }),
);

/** PATCH /sdlc/claw/artifact-types/:folderId: the body checked with the path's folderId in it. */
export const sdlcClawRenameArtifactType = controller(api.sdlc.claw.renameArtifactType, { invalidRequest }, async ({ params, body, user }) =>
  clientErrors(async () => {
    const input = renameSdlcArtifactTypeSchema.parse({
      ...(body as Record<string, unknown>),
      folderId: params.folderId,
    });
    const artifactType = await sdlcHub.renameArtifactType(callerOf(user), input.channelId, input.folderId, input.name);
    return { success: true as const, artifactType };
  }),
);

/** POST /sdlc/claw/artifacts: a wiki page when the body names an artifactType, else an artifact. */
export const sdlcClawCreateArtifact = controller(api.sdlc.claw.createArtifact, { invalidRequest }, async ({ body, user }, reply) =>
  clientErrors(async () => {
    const actor = callerOf(user);
    const artifact =
      'artifactType' in body ? await sdlcHub.createWikiPage(actor, body) : await sdlcHub.createArtifactFromClaw(actor, body);
    reply.status(201);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/update */
export const sdlcClawUpdateArtifact = controller(api.sdlc.claw.updateArtifact, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.updateArtifactFromClaw(callerOf(user), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/section */
export const sdlcClawEditArtifactSection = controller(api.sdlc.claw.editArtifactSection, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.editArtifactSectionFromClaw(callerOf(user), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/move */
export const sdlcClawMoveArtifact = controller(api.sdlc.claw.moveArtifact, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.moveArtifactFromClaw(callerOf(user), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/archive */
export const sdlcClawArchiveArtifact = controller(api.sdlc.claw.archiveArtifact, { invalidRequest }, async ({ body, user }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.archiveArtifactFromClaw(callerOf(user), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/list */
export const sdlcClawListArtifacts = controller(api.sdlc.claw.listArtifacts, { invalidRequest, encryptAnswer: true }, async ({ body, user }) => {
  const artifacts = await artifactStore.listArtifacts({ ...body, ...callerOf(user) });
  return { success: true as const, artifacts };
});

/** POST /sdlc/claw/artifacts/read: the artifact as it is now, or its `versionId`. */
export const sdlcClawReadArtifact = controller(api.sdlc.claw.readArtifact, { invalidRequest, encryptAnswer: true }, async ({ body, user }) => {
  const input = { ...callerOf(user), canvasId: body.canvasId };
  const read = body.versionId
    ? await artifactStore.readVersion({ ...input, versionId: body.versionId })
    : await artifactStore.readArtifact(input);
  return { success: true as const, ...read };
});

/** POST /sdlc/claw/artifacts/versions/list */
export const sdlcClawListArtifactVersions = controller(
  api.sdlc.claw.listArtifactVersions,
  { invalidRequest, encryptAnswer: true },
  async ({ body, user }) => {
    const page = await artifactStore.listVersions({ ...body, ...callerOf(user) });
    return { success: true as const, ...page };
  },
);

/** POST /sdlc/claw/wiki-pages/list */
export const sdlcClawListWikiPages = controller(api.sdlc.claw.listWikiPages, { invalidRequest, encryptAnswer: true }, async ({ body, user }) => {
  const { userId, workspaceId } = callerOf(user);
  const pages = await sdlcWikiPageStore.listPages({ ...body, workspaceId, actorUserId: userId });
  return { success: true as const, pages };
});

/** POST /sdlc/claw/wiki-pages */
export const sdlcClawWriteWikiPage = controller(api.sdlc.claw.writeWikiPage, { invalidRequest, encryptAnswer: true }, async ({ body, user }) => {
  const { userId, workspaceId } = callerOf(user);
  const page = await sdlcWikiPageStore.write({ ...body, workspaceId, actorUserId: userId });
  return { success: true as const, page };
});

/** POST /sdlc/claw/pull-requests */
export const sdlcClawCreatePullRequest = controller(api.sdlc.claw.createPullRequest, { invalidRequest }, async ({ body, user }, reply) => {
  const pullRequest = await sdlcVcs.createPullRequest(callerOf(user), body);
  reply.status(201);
  return { success: true as const, pullRequest };
});
