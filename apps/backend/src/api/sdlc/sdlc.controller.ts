import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { AppError } from '@/middleware/errorHandler';
import { SdlcHubService, type SdlcActor } from '@/sdlc';
import { cleanupLegacySdlc } from '@/sdlc/cleanupLegacy';
import { linkHubSkill, listHubKnowledgeLinks, setHubPin, unlinkHubSkill } from '@/sdlc/hubKnowledge';
import { sdlcAgentContext } from '@/sdlc/SdlcAgentContextService';
import { listEnvironments } from '@/sdlc/sdlcEnvironment';
import { listHubAgents, markHubAgentPending } from '@/sdlc/sdlcHubAgents';
import { requireSdlcProjectAccess } from '@/sdlc/sdlcProjectAccess';
import {
  createSandboxProfile,
  listSandboxProfiles,
  resetSandboxProfile,
  setSandboxProfileEnabled,
  updateSandboxProfile,
} from '@/sdlc/sdlcSandboxProfiles';
import { sdlcVcs } from '@/sdlc/vcs';
import { deriveAccessStatus } from '@/sdlc/vcs/accessStatus';
import { CLAW_ADMIN_PASSKEY_HEADER, listClawSandboxTemplates } from '@/services/clawSandboxProfilesService';
import type { AuthenticatedUser } from '@/types/express';

// ─── SDLC hub (/sdlc/...) ───────────────────────────────────────────────────

const sdlcHub = new SdlcHubService();
const prisma = DatabaseClient.getInstance();

/** As the errorHandler answers an AppError: a 400 in the app's error shape. */
const invalidRequest = () =>
  new ContractError(400, { success: false, error: 'Invalid request', timestamp: new Date().toISOString() });
const options = { invalidRequest };

function actorOf(user: AuthenticatedUser | undefined): SdlcActor {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) {
    throw new AppError('Unauthorized', 401);
  }
  return { userId, workspaceId };
}

export const sdlcCreateRepository = controller(api.sdlc.createRepository, { ...options }, async ({ body, user }, reply) => {
  const repository = await sdlcHub.createRepository(actorOf(user), body);
  reply.status(201);
  return { success: true as const, repository };
});

export const sdlcResolveRepositoryLink = controller(api.sdlc.resolveRepositoryLink, { ...options }, async ({ body, user }) => {
  const link = await sdlcHub.resolveRepositoryLink(actorOf(user), body);
  return { success: true as const, link };
});

export const sdlcCreateChannel = controller(api.sdlc.createChannel, { ...options }, async ({ body, user }, reply) => {
  const channel = await sdlcHub.createChannel(actorOf(user), body);
  reply.status(201);
  return { success: true as const, channel };
});

/** Spans every workspace, so it needs the migration admin role. */
export const sdlcCleanupLegacy = controller(
  api.sdlc.cleanupLegacy,
  { ...options, checks: { ticketMigration: resourceAccess('TICKET-MIGRATION', AccessType.ADMIN) } },
  async ({ body }) => ({ success: true as const, ...(await cleanupLegacySdlc(body)) })
);

export const sdlcGetChannel = controller(api.sdlc.getChannel, { ...options }, async ({ params, user }) => {
  const channel = await sdlcHub.getChannel(actorOf(user), params.channelId);
  return { success: true as const, channel };
});

export const sdlcAddChannelRepositories = controller(api.sdlc.addChannelRepositories, { ...options }, async ({ params, body, user }) => {
  const result = await sdlcHub.addChannelRepositories(actorOf(user), params.channelId, body.repoIds);
  return { success: true as const, ...result };
});

export const sdlcListAgents = controller(api.sdlc.listAgents, { ...options }, async ({ params, user }) => {
  const agents = await listHubAgents(prisma, actorOf(user), params.channelId);
  return { success: true as const, ...agents };
});

export const sdlcMarkAgentPending = controller(api.sdlc.markAgentPending, { ...options }, async ({ params, body, user }, reply) => {
  await markHubAgentPending(prisma, actorOf(user), params.channelId, body.agentId);
  reply.status(204);
  return null;
});

export const sdlcListKnowledge = controller(api.sdlc.listKnowledge, { ...options }, async ({ params, user }) => {
  const links = await listHubKnowledgeLinks(actorOf(user), params.channelId);
  return { success: true as const, ...links };
});

export const sdlcLinkKnowledgeSkill = controller(api.sdlc.linkKnowledgeSkill, { ...options }, async ({ params, body, user }, reply) => {
  await linkHubSkill(actorOf(user), params.channelId, body.skillId);
  reply.status(204);
  return null;
});

export const sdlcUnlinkKnowledgeSkill = controller(api.sdlc.unlinkKnowledgeSkill, { ...options }, async ({ params, user }, reply) => {
  await unlinkHubSkill(actorOf(user), params.channelId, params.skillId);
  reply.status(204);
  return null;
});

export const sdlcSetKnowledgePin = controller(api.sdlc.setKnowledgePin, { ...options }, async ({ params, body, user }, reply) => {
  await setHubPin(actorOf(user), params.channelId, body);
  reply.status(204);
  return null;
});

export const sdlcListEnvironments = controller(
  api.sdlc.listEnvironments,
  { ...options, checks: { sdlc: resourceAccess('SDLC', AccessType.READ) } },
  async ({ user }) => {
    const environments = await listEnvironments(prisma, actorOf(user));
    return { success: true as const, environments };
  }
);

export const sdlcListSandboxProfiles = controller(api.sdlc.listSandboxProfiles, { ...options }, async ({ user }) => ({
  success: true as const,
  ...(await listSandboxProfiles(prisma, actorOf(user))),
}));

export const sdlcListSandboxTemplates = controller(api.sdlc.listSandboxTemplates, { ...options }, async ({ user }) => ({
  success: true as const,
  templates: await listClawSandboxTemplates(actorOf(user).workspaceId),
}));

export const sdlcCreateSandboxProfile = controller(api.sdlc.createSandboxProfile, { ...options }, async ({ body, user }, reply) => {
  await createSandboxProfile(prisma, actorOf(user), body);
  reply.status(201);
  return { success: true as const };
});

export const sdlcUpdateSandboxProfile = controller(api.sdlc.updateSandboxProfile, { ...options }, async ({ params, body, user }) => {
  await updateSandboxProfile(prisma, actorOf(user), params.key, body.config);
  return { success: true as const };
});

export const sdlcResetSandboxProfile = controller(api.sdlc.resetSandboxProfile, { ...options }, async ({ params, user }, reply) => {
  await resetSandboxProfile(prisma, actorOf(user), params.key);
  reply.status(204);
  return null;
});

// The admin's passkey for this switch, as their browser sent it: handed on to claw-auth unchanged, for this call only.
export const sdlcSetSandboxProfileEnabled = controller(api.sdlc.setSandboxProfileEnabled, { ...options }, async ({ params, body, user, headers }, reply) => {
  const passkey = headers[CLAW_ADMIN_PASSKEY_HEADER];
  await setSandboxProfileEnabled(prisma, actorOf(user), params.key, body.enabled, typeof passkey === 'string' ? passkey : undefined);
  reply.status(204);
  return null;
});

export const sdlcRemoveChannelRepository = controller(api.sdlc.removeChannelRepository, { ...options }, async ({ params, user }, reply) => {
  await sdlcHub.removeChannelRepository(actorOf(user), params.channelId, params.repoId);
  reply.status(204);
  return null;
});

export const sdlcSetArtifactArchived = controller(api.sdlc.setArtifactArchived, { ...options }, async ({ params, body, user }, reply) => {
  await sdlcHub.setArtifactArchived(actorOf(user), params.channelId, params.canvasId, body.archived);
  reply.status(204);
  return null;
});

export const sdlcListVcsCredentials = controller(api.sdlc.listVcsCredentials, { ...options }, async ({ user }) => {
  const credentials = await sdlcVcs.listCredentials(actorOf(user));
  return { success: true as const, credentials };
});

export const sdlcListVcsProviders = controller(api.sdlc.listVcsProviders, { ...options }, async ({ user }) => {
  const providers = await sdlcVcs.providerHosts(actorOf(user).workspaceId);
  return { success: true as const, providers };
});

export const sdlcCreateVcsCredential = controller(api.sdlc.createVcsCredential, { ...options }, async ({ body, user }, reply) => {
  const credential = await sdlcVcs.createCredential(actorOf(user), body);
  reply.status(201);
  return { success: true as const, credential };
});

export const sdlcUpdateVcsCredential = controller(api.sdlc.updateVcsCredential, { ...options }, async ({ params, body, user }) => {
  const credential = await sdlcVcs.updateCredential(actorOf(user), params.credentialId, body);
  return { success: true as const, credential };
});

export const sdlcValidateVcsCredential = controller(api.sdlc.validateVcsCredential, { ...options }, async ({ params, user }) => {
  const credential = await sdlcVcs.revalidateCredential(actorOf(user), params.credentialId);
  return { success: true as const, credential };
});

export const sdlcDeleteVcsCredential = controller(api.sdlc.deleteVcsCredential, { ...options }, async ({ params, user }, reply) => {
  await sdlcVcs.deleteCredential(actorOf(user), params.credentialId);
  reply.status(204);
  return null;
});

export const sdlcListProjectRepositories = controller(api.sdlc.listProjectRepositories, { ...options }, async ({ params, user }) => {
  const actor = actorOf(user);
  const project = await prisma.project.findFirst({
    where: { id: params.projectId, workspaceId: actor.workspaceId },
    select: { id: true },
  });
  if (!project) throw new AppError('Project not found', 404);
  // Project access is the gate, not hub membership.
  await requireSdlcProjectAccess(prisma, actor, project.id);
  const repositories = await prisma.repo.findMany({
    where: { projectId: project.id, workspaceId: actor.workspaceId },
    select: {
      id: true,
      name: true,
      url: true,
      canonicalUrl: true,
      baseBranch: true,
      accessCapabilities: true,
      vcsCredentialId: true,
    },
    orderBy: { name: 'asc' },
  });
  return {
    success: true as const,
    repositories: repositories.map((repository) => {
      let provider: string | null = null;
      try {
        provider = sdlcVcs.parseRepositoryUrl(repository.canonicalUrl || repository.url).provider;
      } catch {
        // A row whose link no Provider parses still lists, so an admin can remove it.
      }
      const access = deriveAccessStatus(repository.accessCapabilities);
      return {
        ...repository,
        accessJobStatus: access.status,
        accessJobErrorMessage: access.errorMessage,
        provider,
        visibility: access.visibility,
        configuredBaseBranch:
          Array.isArray(repository.baseBranch) && typeof repository.baseBranch[0] === 'string'
            ? repository.baseBranch[0]
            : null,
      };
    }),
  };
});

export const sdlcSearchProjectRepositories = controller(api.sdlc.searchProjectRepositories, { ...options }, async ({ params, query, user }) => {
  const q = typeof query.q === 'string' ? query.q.slice(0, 120) : '';
  const repositories = await sdlcHub.searchProjectRepositories(
    actorOf(user),
    params.projectId,
    { provider: query.provider, host: query.host },
    q
  );
  return { success: true as const, repositories };
});

export const sdlcCheckRepositoryAccess = controller(api.sdlc.checkRepositoryAccess, { ...options }, async ({ params, body, user }) => {
  const result = await sdlcVcs.checkRepositoryAccess(actorOf(user), params.repoId, body);
  return { success: true as const, ...result };
});

export const sdlcListRepositoryContexts = controller(api.sdlc.listRepositoryContexts, { ...options }, async ({ query, user }) => {
  const q = typeof query.q === 'string' ? query.q : '';
  const requestedLimit = Number(query.limit);
  const limit = Number.isFinite(requestedLimit) ? requestedLimit : 20;
  const contexts = await sdlcHub.listRepositoryRunContexts(actorOf(user), q, limit);
  return { success: true as const, contexts };
});

export const sdlcChannelContext = controller(api.sdlc.channelContext, { ...options }, async ({ params, query, user }) => {
  const conversationId = typeof query.conversationId === 'string' ? query.conversationId.trim() : '';
  if (!conversationId) throw new AppError('conversationId is required', 400);
  const threadConversationId =
    typeof query.threadConversationId === 'string' ? query.threadConversationId.trim() || undefined : undefined;
  try {
    const context = await sdlcAgentContext.buildForHub(actorOf(user), params.channelId, {
      conversationId,
      threadConversationId,
    });
    return { success: true as const, context };
  } catch (error) {
    if (error instanceof AppError && [403, 404, 409].includes(error.statusCode)) {
      return { success: true as const, context: null };
    }
    throw error;
  }
});

export const sdlcChannelNavTarget = controller(api.sdlc.channelNavTarget, { ...options }, async ({ params, query, user }) => {
  const target = await sdlcHub.navTarget(actorOf(user), params.channelId, query);
  return { success: true as const, target };
});

export const sdlcRepositoryContext = controller(api.sdlc.repositoryContext, { ...options }, async ({ params, query, user }) => {
  const conversationId = typeof query.conversationId === 'string' ? query.conversationId.trim() : '';
  if (!conversationId) throw new AppError('conversationId is required', 400);
  const context = await sdlcHub.getRepositoryRunContext(actorOf(user), params.repoId, conversationId);
  return { success: true as const, context };
});

export const sdlcCreateLink = controller(api.sdlc.createLink, { ...options }, async ({ params, body, user }, reply) => {
  const { channelId: rawChannelId, ...input } = body;
  const channelId = typeof rawChannelId === 'string' ? rawChannelId : undefined;
  const link = await sdlcHub.linkContext(actorOf(user), params.repoId, input, channelId);
  reply.status(201);
  return { success: true as const, link };
});

export const sdlcDeleteLink = controller(api.sdlc.deleteLink, { ...options }, async ({ params, user }, reply) => {
  await sdlcHub.unlinkContext(actorOf(user), params.repoId, params.linkId);
  reply.status(204);
  return null;
});
