import { z } from 'zod';
// import { resolveSdlcAgentRepositorySchema } from '@xyne/shared'; (disabled route)
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import {
  // The disabled routes': getSdlcRepositoryContextForActor, promoteRegisteredSdlcAgentForBot.
  linkSdlcHubSkillForActor,
  readSdlcHubKnowledgeForActor,
} from '@/bypassAcl/apiRouteServices';
import { clawForUser } from './clawService';

// ─── SDLC service-to-service routes (/internal/sdlc/...): claw-auth. ───────────────────────────
// Same answers as the Express routers they replace (routes/sdlc*Internal.ts), including the
// errors: the app's errorHandler answered every error, so they still do (asBefore).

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

// DISABLED: nothing calls it.
// export const internalSdlcRepositoryContext = controller(api.internal.sdlc.agent.repositoryContext, clawOptions, async ({ body }) =>
//   asBefore(async () => {
//     const input = resolveSdlcAgentRepositorySchema.parse(body);
//     return getSdlcRepositoryContextForActor(input);
//   }),
// );

// The hub routes: claw-auth alone calls them, signs each call, and sends the Claw user token of the person it is for.

const hubKnowledgeSchema = z.object({ channelId: z.string().min(1) });

/** Claw-auth adds these to every run a person starts in the hub. */
export const internalSdlcHubKnowledge = controller(api.internal.sdlc.agent.hubKnowledge, clawForUser, async ({ body, access }) =>
  asBefore(async () => {
    const input = hubKnowledgeSchema.parse(body);
    const knowledge = await readSdlcHubKnowledgeForActor(input.channelId, access.clawUser.sub);
    return { success: true as const, ...knowledge };
  }),
);

const hubSkillSchema = z.object({ channelId: z.string().min(1), skillId: z.string().min(1).max(64) });

/** Claw-auth calls this when a person approves a skill made during a run, so it is linked to its hub, as that person (their Claw user token). */
export const internalSdlcHubSkill = controller(api.internal.sdlc.agent.hubSkill, clawForUser, async ({ body, access }) =>
  asBefore(async () => {
    const input = hubSkillSchema.parse(body);
    return linkSdlcHubSkillForActor({ ...input, actorUserId: access.clawUser.sub });
  }),
);

// DISABLED: nothing calls it.
// const agentRegisteredSchema = z.object({
//   agentId: z.string().min(1),
//   botUserId: z.string().min(1),
// });
//
// /** Claw-auth calls this when an agent's Spaces app is installed, so hub-created agents join their hub. */
// export const internalSdlcAgentRegistered = controller(api.internal.sdlc.agent.registered, clawOptions, async ({ body }) =>
//   asBefore(async () => {
//     const { agentId, botUserId } = agentRegisteredSchema.parse(body);
//     const hubs = await promoteRegisteredSdlcAgentForBot(agentId, botUserId);
//     return { success: true as const, hubs };
//   }),
// );
