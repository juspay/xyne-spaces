import type { IncomingHttpHeaders } from 'node:http';
import { z, ZodError, type ZodType } from 'zod';
import {
  createSdlcPullRequestSchema,
  listSdlcWikiPagesSchema,
  resolveSdlcAgentRepositorySchema,
  writeSdlcWikiPageSchema,
} from '@xyne/shared';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { AppError, zodErrorToAppError } from '@/middleware/errorHandler';
import {
  createSdlcPullRequestForActor,
  getSdlcRepositoryContextForActor,
  linkSdlcHubSkillForActor,
  listSdlcArtifactsForActor,
  listSdlcArtifactVersionsForActor,
  listSdlcWikiPagesForActor,
  promoteRegisteredSdlcAgentForBot,
  readSdlcArtifactForActor,
  readSdlcHubKnowledgeForActor,
  writeSdlcWikiPageForActor,
} from '@/bypassAcl/apiRouteServices';
import { clawService } from './clawService';

// ─── SDLC service-to-service routes (/internal/sdlc/...): Claw and claw-auth. ──────────────────
// Same answers as the Express routers they replace (routes/sdlc*Internal.ts), including the
// errors: the app's errorHandler answered every error, so they still do (asBefore).

/**
 * The S2S key check app.ts ran before these routers: `x-s2s-key` must be INTERNAL_S2S_KEY,
 * else the same 401. (claw-auth holds no shared key; it signs instead: clawService.)
 */
async function s2sKey(input: CheckInput<unknown>): Promise<void> {
  const supplied = input.headers['x-s2s-key'];
  const accepted = [config.internalS2sKey].filter(Boolean);
  if (accepted.length === 0 || !accepted.includes(String(supplied || ''))) {
    throw new ContractError(401, { error: 'Invalid or missing S2S key' });
  }
}

const options = { checks: { s2sKey } };

/** The hub routes: claw-auth alone calls them, and signs each call. */
const clawOptions = { checks: { clawService } };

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

export const internalSdlcRepositoryContext = controller(api.internal.sdlc.agent.repositoryContext, clawOptions, async ({ body }) =>
  asBefore(async () => {
    const input = resolveSdlcAgentRepositorySchema.parse(body);
    return getSdlcRepositoryContextForActor(input);
  }),
);

const hubKnowledgeSchema = z.object({
  channelId: z.string().min(1),
  actorUserId: z.string().min(1),
});

/** Claw-auth adds these to every run that starts in the hub. */
export const internalSdlcHubKnowledge = controller(api.internal.sdlc.agent.hubKnowledge, clawOptions, async ({ body }) =>
  asBefore(async () => {
    const input = hubKnowledgeSchema.parse(body);
    const knowledge = await readSdlcHubKnowledgeForActor(input.channelId, input.actorUserId);
    return { success: true as const, ...knowledge };
  }),
);

const hubSkillSchema = hubKnowledgeSchema.extend({ skillId: z.string().min(1).max(64) });

/** Claw-auth calls this when a skill is created during a run, so a hub run's skill is linked to its hub. */
export const internalSdlcHubSkill = controller(api.internal.sdlc.agent.hubSkill, clawOptions, async ({ body }) =>
  asBefore(async () => {
    const input = hubSkillSchema.parse(body);
    return linkSdlcHubSkillForActor(input);
  }),
);

const agentRegisteredSchema = z.object({
  agentId: z.string().min(1),
  botUserId: z.string().min(1),
});

/** Claw-auth calls this when an agent's Spaces app is installed, so hub-created agents join their hub. */
export const internalSdlcAgentRegistered = controller(api.internal.sdlc.agent.registered, clawOptions, async ({ body }) =>
  asBefore(async () => {
    const { agentId, botUserId } = agentRegisteredSchema.parse(body);
    const hubs = await promoteRegisteredSdlcAgentForBot(agentId, botUserId);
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
    const artifacts = await listSdlcArtifactsForActor({ ...trusted, ...filters });
    return { success: true as const, artifacts };
  }),
);

export const internalSdlcArtifactsCurrentRead = controller(api.internal.sdlc.artifactVersions.currentRead, options, async ({ body, headers }) =>
  asBefore(async () => {
    const trusted = binding(body, headers);
    const versionId = String((body as Record<string, unknown>).versionId ?? '').trim();
    const canvasId = canvasIdOf(body);
    const result = await readSdlcArtifactForActor(trusted, canvasId, versionId);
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
    const canvasId = canvasIdOf(body);
    const result = await listSdlcArtifactVersionsForActor({
      ...trusted,
      canvasId,
      limit: rawLimit,
      ...(cursor ? { cursor } : {}),
    });
    return { success: true, ...result };
  }),
);

// ─── /internal/sdlc/vcs ─────────────────────────────────────────────────────

export const internalSdlcPullRequests = controller(api.internal.sdlc.vcs.pullRequests, options, async ({ body, headers }, reply) =>
  asBefore(async () => {
    const input = createSdlcPullRequestSchema.parse(body);
    // Without hub context the model fills actorUserId, so the signed session's user decides.
    if (input.actorUserId && actingUserId(headers) !== input.actorUserId) {
      throw new AppError('SDLC pull request binding mismatch', 403);
    }
    const pullRequest = await createSdlcPullRequestForActor(input.actorUserId || actingUserId(headers), input);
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
    const input = parseWiki(listSdlcWikiPagesSchema, body, headers);
    const pages = await listSdlcWikiPagesForActor(input);
    return { success: true as const, pages };
  }),
);

export const internalSdlcWikiPagesWrite = controller(api.internal.sdlc.wiki.pagesWrite, options, async ({ body, headers }) =>
  asBefore(async () => {
    const input = parseWiki(writeSdlcWikiPageSchema, body, headers);
    const page = await writeSdlcWikiPageForActor(input);
    return { success: true as const, page };
  }),
);
