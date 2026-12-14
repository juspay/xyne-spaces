import type { IncomingHttpHeaders } from 'http';
import { UserType, renameSdlcArtifactTypeSchema, sdlcRepoIds } from '@xyne/shared';
import { UnreadableString, api } from '@xyne/spec';
import { ZodError, type z } from 'zod';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import { SdlcHubService, type SdlcActor } from '@/sdlc';
import type { AuthenticatedUser } from '@/types/express';

// ─── SDLC hub writes (/sdlc/claw/...) ───────────────────────────────────────────
// The dashboard's SDLC screen, and Claw calling as the user (session login). An APP/AGENT user
// acts for the initiating user it names in x-xyne-acting-user-id (actorFor).
// Refusals answer errorHandler's { success: false, error, timestamp }: an AppError thrown here
// reaches it, and a bad body is answered in the same shape.

const prisma = DatabaseClient.getInstance();
const sdlcHub = new SdlcHubService();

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

/**
 * The SDLC actor: the caller, or, when the caller is an APP/AGENT user, the initiating user it
 * names in x-xyne-acting-user-id (a non-app user of the same workspace).
 */
async function actorFor(user: AuthenticatedUser | undefined, headers: Readonly<IncomingHttpHeaders>): Promise<SdlcActor> {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new AppError('Unauthorized', 401);
  const caller = await prisma.user.findUnique({
    where: { id: userId },
    select: { userType: true, workspaceId: true },
  });
  if (caller?.userType !== UserType.APP && caller?.userType !== UserType.AGENT) return { userId, workspaceId };

  const actingUserHeader = headers['x-xyne-acting-user-id'];
  const actingUserId = typeof actingUserHeader === 'string' ? actingUserHeader.trim() : '';
  if (!actingUserId) {
    throw new AppError('SDLC app requests require an initiating user', 403);
  }
  const actingUser = await prisma.user.findFirst({
    where: {
      id: actingUserId,
      workspaceId,
      userType: { notIn: [UserType.APP, UserType.AGENT] },
    },
    select: { id: true },
  });
  if (!actingUser) {
    throw new AppError('Initiating user is unavailable in this workspace', 403);
  }
  return { userId: actingUser.id, workspaceId, isApp: true };
}

/** POST /sdlc/claw/links */
export const sdlcClawCreateLink = controller(api.sdlc.claw.createLink, { invalidRequest }, async ({ body, user, headers }, reply) =>
  clientErrors(async () => {
    const { repoId, repoIds, channelId, ...linkInput } = body;
    const namedRepoId = sdlcRepoIds({ repoId, repoIds })[0] ?? null;
    if (!channelId && !namedRepoId) {
      throw new AppError('channelId is required', 400);
    }
    const link = await sdlcHub.linkContext(await actorFor(user, headers), channelId ? null : namedRepoId, linkInput, channelId);
    reply.status(201);
    return { success: true as const, link };
  }),
);

/** POST /sdlc/claw/entity-links/list. `otherName` is plain (a ticket, a channel) or a sealed title (a canvas, a call). */
export const sdlcClawListEntityLinks = controller(api.sdlc.claw.listEntityLinks, { invalidRequest, encryptAnswer: true }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const links = await sdlcHub.listEntityLinks(await actorFor(user, headers), body);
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
export const sdlcClawListRepositories = controller(api.sdlc.claw.listRepositories, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const input = body as { query?: unknown; limit?: unknown } | null | undefined;
    const query = typeof input?.query === 'string' ? input.query : '';
    const requestedLimit = Number(input?.limit);
    const repositories = await sdlcHub.listRepositoryRunContexts(
      await actorFor(user, headers),
      query,
      Number.isFinite(requestedLimit) ? requestedLimit : 20,
      channelIdFrom(body),
    );
    return { success: true as const, repositories };
  }),
);

/** POST /sdlc/claw/tracks/list */
export const sdlcClawListTracks = controller(api.sdlc.claw.listTracks, { invalidRequest, encryptAnswer: true }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const channelId = channelIdFrom(body);
    if (!channelId) throw new AppError('channelId is required', 400);
    const tracks = await sdlcHub.listTracks(await actorFor(user, headers), channelId);
    return { success: true as const, tracks };
  }),
);

/** POST /sdlc/claw/tracks */
export const sdlcClawCreateTrack = controller(api.sdlc.claw.createTrack, { invalidRequest, encryptAnswer: true }, async ({ body, user, headers }, reply) =>
  clientErrors(async () => {
    const track = await sdlcHub.createTrack(await actorFor(user, headers), body);
    reply.status(201);
    return { success: true as const, track };
  }),
);

/** POST /sdlc/claw/track-folders */
export const sdlcClawCreateTrackFolder = controller(api.sdlc.claw.createTrackFolder, { invalidRequest }, async ({ body, user, headers }, reply) =>
  clientErrors(async () => {
    const folder = await sdlcHub.createTrackFolderFromClaw(await actorFor(user, headers), body);
    reply.status(201);
    return { success: true as const, folder };
  }),
);

/** POST /sdlc/claw/artifact-types/list */
export const sdlcClawListArtifactTypes = controller(api.sdlc.claw.listArtifactTypes, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const channelId = channelIdFrom(body);
    if (!channelId) throw new AppError('channelId is required', 400);
    const artifactTypes = await sdlcHub.listArtifactTypes(await actorFor(user, headers), channelId);
    return { success: true as const, artifactTypes };
  }),
);

/** POST /sdlc/claw/artifact-types */
export const sdlcClawCreateArtifactType = controller(api.sdlc.claw.createArtifactType, { invalidRequest }, async ({ body, user, headers }, reply) =>
  clientErrors(async () => {
    const artifactType = await sdlcHub.createArtifactType(await actorFor(user, headers), body.channelId, body.name);
    reply.status(201);
    return { success: true as const, artifactType };
  }),
);

/** PATCH /sdlc/claw/artifact-types/:folderId: the body checked with the path's folderId in it. */
export const sdlcClawRenameArtifactType = controller(api.sdlc.claw.renameArtifactType, { invalidRequest }, async ({ params, body, user, headers }) =>
  clientErrors(async () => {
    const input = renameSdlcArtifactTypeSchema.parse({
      ...(body as Record<string, unknown>),
      folderId: params.folderId,
    });
    const artifactType = await sdlcHub.renameArtifactType(await actorFor(user, headers), input.channelId, input.folderId, input.name);
    return { success: true as const, artifactType };
  }),
);

/** POST /sdlc/claw/artifacts: a wiki page when the body names an artifactType, else an artifact. */
export const sdlcClawCreateArtifact = controller(api.sdlc.claw.createArtifact, { invalidRequest }, async ({ body, user, headers }, reply) =>
  clientErrors(async () => {
    const actor = await actorFor(user, headers);
    const artifact =
      'artifactType' in body ? await sdlcHub.createWikiPage(actor, body) : await sdlcHub.createArtifactFromClaw(actor, body);
    reply.status(201);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/update */
export const sdlcClawUpdateArtifact = controller(api.sdlc.claw.updateArtifact, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.updateArtifactFromClaw(await actorFor(user, headers), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/section */
export const sdlcClawEditArtifactSection = controller(api.sdlc.claw.editArtifactSection, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.editArtifactSectionFromClaw(await actorFor(user, headers), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/move */
export const sdlcClawMoveArtifact = controller(api.sdlc.claw.moveArtifact, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.moveArtifactFromClaw(await actorFor(user, headers), body);
    return { success: true as const, artifact };
  }),
);

/** POST /sdlc/claw/artifacts/archive */
export const sdlcClawArchiveArtifact = controller(api.sdlc.claw.archiveArtifact, { invalidRequest }, async ({ body, user, headers }) =>
  clientErrors(async () => {
    const artifact = await sdlcHub.archiveArtifactFromClaw(await actorFor(user, headers), body);
    return { success: true as const, artifact };
  }),
);
