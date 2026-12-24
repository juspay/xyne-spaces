import { z } from 'zod';
import { resolveSdlcAgentRepositorySchema } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { verifiedClawUser } from '@/framework/clawUser';
import { CLAW_USER_TOKEN_HEADER } from '@/services/clawUserToken';
import { AppError } from '@/middleware/errorHandler';
import {
  getSdlcRepositoryContextForActor,
  linkSdlcHubSkillForActor,
  promoteRegisteredSdlcAgentForBot,
  readSdlcHubKnowledgeForActor,
} from '@/bypassAcl/apiRouteServices';
import { clawService } from './clawService';

// ─── SDLC service-to-service routes (/internal/sdlc/...): claw-auth. ───────────────────────────
// Same answers as the Express routers they replace (routes/sdlc*Internal.ts), including the
// errors: the app's errorHandler answered every error, so they still do (asBefore).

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

// ─── /internal/sdlc/agent ───────────────────────────────────────────────────

export const internalSdlcRepositoryContext = controller(api.internal.sdlc.agent.repositoryContext, clawOptions, async ({ body }) =>
  asBefore(async () => {
    const input = resolveSdlcAgentRepositorySchema.parse(body);
    return getSdlcRepositoryContextForActor(input);
  }),
);

async function hubActor({ headers }: CheckInput<unknown>) {
  const token = headers[CLAW_USER_TOKEN_HEADER];
  const verified = typeof token === 'string' && await verifiedClawUser(token);
  if (!verified || typeof verified === 'string') throw new ContractError(401, { error: 'Unauthorized' });
  return verified.claims.sub;
}

const hubOptions = { checks: { clawService, hubActor } };

export const internalSdlcHubKnowledge = controller(api.internal.sdlc.agent.hubKnowledge, hubOptions, async ({ body, access }) =>
  asBefore(async () => {
    const knowledge = await readSdlcHubKnowledgeForActor(body.channelId, access.hubActor);
    return { success: true as const, ...knowledge };
  }),
);

export const internalSdlcHubSkill = controller(api.internal.sdlc.agent.hubSkill, hubOptions, async ({ body, access }) =>
  asBefore(() => linkSdlcHubSkillForActor({ ...body, actorUserId: access.hubActor })),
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
