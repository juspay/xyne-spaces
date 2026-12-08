import type { IncomingHttpHeaders } from 'node:http';
import { z, ZodError, type ZodType } from 'zod';
import {
  bootstrapSdlcRuntimeCredentialSchema,
  createSdlcPullRequestSchema,
  listSdlcWikiPagesSchema,
  resolveSdlcAgentRepositorySchema,
  writeSdlcWikiPageSchema,
} from '@xyne/shared';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import { SdlcHubService } from '@/sdlc';
import { SdlcArtifactVersionStore } from '@/sdlc/SdlcArtifactVersionStore';
import { linkHubSkill, readHubKnowledge } from '@/sdlc/hubKnowledge';
import { promoteRegisteredAgent } from '@/sdlc/sdlcHubAgents';
import { sdlcVcs } from '@/sdlc/vcs';
import { sdlcWikiPageStore } from '@/sdlc/wiki/SdlcWikiPageStore';

// ─── SDLC service-to-service routes (/internal/sdlc/...): Claw and claw-auth. ──────────────────
// Same answers as the Express routers they replace (routes/sdlc*Internal.ts), including the
// errors: the app's errorHandler answered every error, so they still do (asBefore).

const prisma = DatabaseClient.getInstance();
const sdlcHub = new SdlcHubService();
const artifactStore = new SdlcArtifactVersionStore();

/**
 * The S2S key check app.ts ran before these routers: `x-s2s-key` must be INTERNAL_S2S_KEY or
 * XYNE_CLAW_S2S_KEY (claw-auth sends whichever it has), else the same 401.
 */
export async function s2sKey(input: CheckInput<unknown>): Promise<void> {
  const supplied = input.headers['x-s2s-key'];
  const accepted = [config.internalS2sKey, config.xyneClaw.s2sKey].filter(Boolean);
  if (accepted.length === 0 || !accepted.includes(String(supplied || ''))) {
    throw new ContractError(401, { error: 'Invalid or missing S2S key' });
  }
}

const options = { checks: { s2sKey } };

/**
 * Runs a handler with the answers Express's errorHandler gave it: an AppError as it is, and any
 * other error (a zod parse failure, a provider error) a 500 with its message.
 */
async function asBefore<T>(handler: () => Promise<T>): Promise<T> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof ContractError || error instanceof AppError) throw error;
    throw new AppError((error as Error | undefined)?.message || 'Internal Server Error', 500);
  }
}

function actingUserId(headers: Readonly<IncomingHttpHeaders>): string {
  return String(headers['x-xyne-acting-user-id'] ?? '').trim();
}

// ─── /internal/sdlc/agent ───────────────────────────────────────────────────

export const internalSdlcRepositoryContext = controller(api.internal.sdlc.agent.repositoryContext, options, async ({ body }) =>
  asBefore(async () => {
    const input = resolveSdlcAgentRepositorySchema.parse(body);
    const repo = await prisma.repo.findUnique({
      where: { id: input.repoId },
      select: { workspaceId: true },
    });
    if (!repo?.workspaceId) throw new AppError('SDLC repository not found', 404);

    const actor = await prisma.user.findFirst({
      where: { id: input.actorUserId, workspaceId: repo.workspaceId },
      select: { id: true },
    });
    if (!actor) {
      throw new AppError('Initiating user is unavailable in this workspace', 403);
    }

    const context = await sdlcHub.getRepositoryRunContext(
      { userId: actor.id, workspaceId: repo.workspaceId },
      input.repoId,
      input.conversationId,
      input.channelId
    );
    return { success: true as const, context };
  }),
);

const hubKnowledgeSchema = z.object({
  channelId: z.string().min(1),
  actorUserId: z.string().min(1),
});

/** Claw-auth adds these to every run that starts in the hub. */
export const internalSdlcHubKnowledge = controller(api.internal.sdlc.agent.hubKnowledge, options, async ({ body }) =>
  asBefore(async () => {
    const input = hubKnowledgeSchema.parse(body);
    const knowledge = await readHubKnowledge(input.channelId, input.actorUserId);
    return { success: true as const, ...knowledge };
  }),
);

const hubSkillSchema = hubKnowledgeSchema.extend({ skillId: z.string().min(1).max(64) });

/** Claw-auth calls this when a skill is created during a run, so a hub run's skill is linked to its hub. */
export const internalSdlcHubSkill = controller(api.internal.sdlc.agent.hubSkill, options, async ({ body }) =>
  asBefore(async () => {
    const input = hubSkillSchema.parse(body);
    const hub = await prisma.channel.findFirst({
      where: { id: input.channelId, type: 'SDLC' },
      select: { workspaceId: true },
    });
    if (hub) {
      await linkHubSkill(
        { userId: input.actorUserId, workspaceId: hub.workspaceId },
        input.channelId,
        input.skillId,
      );
    }
    return { linked: Boolean(hub) };
  }),
);

const agentRegisteredSchema = z.object({
  agentId: z.string().min(1),
  botUserId: z.string().min(1),
});

/** Claw-auth calls this when an agent's Spaces app is installed, so hub-created agents join their hub. */
export const internalSdlcAgentRegistered = controller(api.internal.sdlc.agent.registered, options, async ({ body }) =>
  asBefore(async () => {
    const { agentId, botUserId } = agentRegisteredSchema.parse(body);
    const hubs = await promoteRegisteredAgent(prisma, agentId, botUserId);
    return { success: true as const, hubs };
  }),
);

// ─── /internal/sdlc/artifact-versions ──────────────────────────────────────

const bindingSchema = z.object({
  workspaceId: z.string().trim().min(1),
  actorUserId: z.string().trim().min(1),
}).passthrough();

const canvasIdSchema = z.string().trim().min(1).max(256);

const listSchema = z.object({
  channelId: z.string().trim().min(1),
  artifactTypeId: z.string().trim().min(1).optional(),
  trackId: z.string().trim().min(1).optional(),
  trackFolderId: z.string().trim().min(1).optional(),
  includeArchived: z.boolean().optional(),
});

function parseHistory<T>(callback: () => T): T {
  try {
    return callback();
  } catch (error) {
    if (error instanceof ZodError) throw zodErrorToAppError(error, 'Invalid artifact history request');
    throw error;
  }
}

function binding(body: unknown, headers: Readonly<IncomingHttpHeaders>) {
  const parsed = parseHistory(() => bindingSchema.parse(body));
  const actingUser = actingUserId(headers);
  if (!actingUser || actingUser !== parsed.actorUserId) {
    throw new AppError('SDLC artifact history binding mismatch', 403);
  }
  return { workspaceId: parsed.workspaceId, userId: parsed.actorUserId };
}

function canvasIdOf(body: unknown): string {
  return parseHistory(() => canvasIdSchema.parse((body as Record<string, unknown>).canvasId));
}

export const internalSdlcArtifactsCurrentList = controller(api.internal.sdlc.artifactVersions.currentList, options, async ({ body, headers }) =>
  asBefore(async () => {
    const trusted = binding(body, headers);
    const filters = parseHistory(() => listSchema.parse(body));
    const artifacts = await artifactStore.listArtifacts({ ...trusted, ...filters });
    return { success: true as const, artifacts };
  }),
);

export const internalSdlcArtifactsCurrentRead = controller(api.internal.sdlc.artifactVersions.currentRead, options, async ({ body, headers }) =>
  asBefore(async () => {
    const trusted = binding(body, headers);
    const versionId = String((body as Record<string, unknown>).versionId ?? '').trim();
    const result = versionId
      ? await artifactStore.readVersion({ ...trusted, canvasId: canvasIdOf(body), versionId })
      : await artifactStore.readArtifact({ ...trusted, canvasId: canvasIdOf(body) });
    return { success: true, ...result };
  }),
);

export const internalSdlcArtifactsList = controller(api.internal.sdlc.artifactVersions.list, options, async ({ body, headers }) =>
  asBefore(async () => {
    const trusted = binding(body, headers);
    const fields = body as Record<string, unknown>;
    const rawLimit = fields.limit === undefined ? 10 : Number(fields.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 25) {
      throw new AppError('limit must be an integer between 1 and 25', 400);
    }
    const cursor = fields.cursor === undefined ? undefined : String(fields.cursor).trim();
    if (fields.cursor !== undefined && !cursor) throw new AppError('cursor must not be empty', 400);
    const result = await artifactStore.listVersions({
      ...trusted,
      canvasId: canvasIdOf(body),
      limit: rawLimit,
      ...(cursor ? { cursor } : {}),
    });
    return { success: true, ...result };
  }),
);

// ─── /internal/sdlc/vcs ─────────────────────────────────────────────────────

export const internalSdlcRuntimeCredentialsBootstrap = controller(api.internal.sdlc.vcs.runtimeCredentialsBootstrap, options, async ({ body }) =>
  asBefore(async () => {
    const input = bootstrapSdlcRuntimeCredentialSchema.parse(body);
    const { envelope, repository } = await sdlcVcs.bootstrapSandboxCredential(input);
    return envelope
      ? { success: true as const, envelope, repository }
      : { success: true as const, anonymous: true as const, repository };
  }),
);

export const internalSdlcPullRequests = controller(api.internal.sdlc.vcs.pullRequests, options, async ({ body, headers }, reply) =>
  asBefore(async () => {
    const input = createSdlcPullRequestSchema.parse(body);
    // Without hub context the model fills actorUserId, so the signed session's user decides.
    if (input.actorUserId && actingUserId(headers) !== input.actorUserId) {
      throw new AppError('SDLC pull request binding mismatch', 403);
    }
    const pullRequest = await sdlcVcs.createPullRequest(input);
    reply.status(201);
    return { success: true as const, pullRequest };
  }),
);

// ─── /internal/sdlc/wiki ────────────────────────────────────────────────────

function parseWiki<T extends { actorUserId: string }>(schema: ZodType<T>, body: unknown, headers: Readonly<IncomingHttpHeaders>): T {
  let input: T;
  try {
    input = schema.parse(body);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const issue = error.issues[0];
    const location = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    throw new AppError(`${location}${issue?.message ?? 'Invalid wiki request'}`, 400);
  }
  if (actingUserId(headers) !== input.actorUserId) {
    throw new AppError('SDLC wiki binding mismatch', 403);
  }
  return input;
}

export const internalSdlcWikiPagesList = controller(api.internal.sdlc.wiki.pagesList, options, async ({ body, headers }) =>
  asBefore(async () => {
    const pages = await sdlcWikiPageStore.listPages(parseWiki(listSdlcWikiPagesSchema, body, headers));
    return { success: true as const, pages };
  }),
);

export const internalSdlcWikiPagesWrite = controller(api.internal.sdlc.wiki.pagesWrite, options, async ({ body, headers }) =>
  asBefore(async () => {
    const page = await sdlcWikiPageStore.write(parseWiki(writeSdlcWikiPageSchema, body, headers));
    return { success: true as const, page };
  }),
);
