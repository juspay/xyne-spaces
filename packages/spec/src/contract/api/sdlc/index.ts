import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import {
  addSdlcChannelRepositoriesSchema,
  attachSdlcRepositorySchema,
  checkSdlcRepositoryAccessSchema,
  createSdlcChannelSchema,
  createSdlcLinkSchema,
  createSdlcVcsCredentialSchema,
  resolveSdlcRepositoryLinkSchema,
  sdlcHubPinSchema,
  sdlcVcsProviderSchema,
  setSdlcArtifactArchivedSchema,
  updateSdlcVcsCredentialSchema,
  type SandboxProfileConfig,
} from '../../types.js';

// ─── SDLC hub (/sdlc/...): dashboard login. ─────────────────────────────────────────────
// Repositories, hubs (SDLC channels), hub agents and knowledge, sandbox profiles, VCS
// credentials and run contexts. The SDLC screen's artifact writes are `claw` (/sdlc/claw/...). The service
// objects (repositories, channels, links, contexts, credentials) pass through as they are, so
// their fields stay open (z.unknown()) and nothing is stripped.

const ok = z.literal(true);
const channelId = z.object({ channelId: z.string() });
const repoId = z.object({ repoId: z.string() });
const profileKey = z.object({ key: z.string() });
const credentialId = z.object({ credentialId: z.string() });
/** A 204 answer: no body. */
const noContent = z.null();

// claw-auth validates the config itself and its first error comes back as a 400.
const sandboxProfileConfigSchema = z.custom<SandboxProfileConfig>(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  'config must be an object',
);

/** `/sdlc`: the SDLC hub screens. Key order is the mount order. */
export const sdlc = route('/sdlc', {
  /** The SDLC screen's artifact, artifact type and link writes (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /** Attaches a repository to a project: answers 201. */
  createRepository: {
    method: 'POST',
    path: '/repositories',
    body: attachSdlcRepositorySchema,
    response: z.object({ success: ok, repository: z.unknown() }),
  },
  resolveRepositoryLink: {
    method: 'POST',
    path: '/repositories/resolve-link',
    body: resolveSdlcRepositoryLinkSchema,
    response: z.object({ success: ok, link: z.unknown() }),
  },
  /** Creates a hub: answers 201. */
  createChannel: {
    method: 'POST',
    path: '/channels',
    body: createSdlcChannelSchema,
    response: z.object({ success: ok, channel: z.unknown() }),
  },
  /** Spans every workspace, so it needs the migration admin role (TICKET-MIGRATION admin). */
  cleanupLegacy: {
    method: 'POST',
    path: '/admin/cleanup-legacy',
    body: z.object({ dryRun: z.boolean().default(true), redis: z.boolean().default(false) }),
    response: z.object({
      success: ok,
      dryRun: z.boolean(),
      canvases: z.number(),
      canvasFolders: z.number(),
      workflows: z.number(),
      executions: z.number(),
      wikiRunLinks: z.number(),
      redisKeys: z.number().nullable(),
    }),
  },
  getChannel: {
    method: 'GET',
    path: '/channels/:channelId',
    params: channelId,
    response: z.object({ success: ok, channel: z.unknown() }),
  },
  addChannelRepositories: {
    method: 'POST',
    path: '/channels/:channelId/repositories',
    params: channelId,
    body: addSdlcChannelRepositoriesSchema,
    response: z.object({ success: ok, repoIds: z.array(z.string()) }),
  },
  listAgents: {
    method: 'GET',
    path: '/channels/:channelId/agents',
    params: channelId,
    response: z.object({ success: ok, memberSlugs: z.array(z.string()), pendingSlugs: z.array(z.string()) }),
  },
  /** Answers 204. */
  markAgentPending: {
    method: 'POST',
    path: '/channels/:channelId/agents/pending',
    params: channelId,
    body: z.object({ agentId: z.string().min(1) }),
    response: noContent,
  },
  listKnowledge: {
    method: 'GET',
    path: '/channels/:channelId/knowledge',
    params: channelId,
    response: z.object({ success: ok, pinnedCanvasIds: z.array(z.string()), skills: z.array(z.unknown()) }),
  },
  /** Answers 204. */
  linkKnowledgeSkill: {
    method: 'POST',
    path: '/channels/:channelId/knowledge/skills',
    params: channelId,
    body: z.object({ skillId: z.string().min(1).max(64) }),
    response: noContent,
  },
  /** Answers 204. */
  unlinkKnowledgeSkill: {
    method: 'DELETE',
    path: '/channels/:channelId/knowledge/skills/:skillId',
    params: z.object({ channelId: z.string(), skillId: z.string() }),
    response: noContent,
  },
  /** Answers 204. */
  setKnowledgePin: {
    method: 'PUT',
    path: '/channels/:channelId/knowledge/pins',
    params: channelId,
    body: sdlcHubPinSchema,
    response: noContent,
  },
  /** SDLC read access. */
  listEnvironments: {
    method: 'GET',
    path: '/environments',
    response: z.object({ success: ok, environments: z.array(z.unknown()) }),
  },
  listSandboxProfiles: {
    method: 'GET',
    path: '/sandbox-profiles',
    response: z.object({ success: ok, profiles: z.array(z.unknown()), canCreateRepoIds: z.array(z.string()) }),
  },
  listSandboxTemplates: {
    method: 'GET',
    path: '/sandbox-profiles/templates',
    response: z.object({ success: ok, templates: z.array(z.unknown()) }),
  },
  /** Answers 201. */
  createSandboxProfile: {
    method: 'POST',
    path: '/sandbox-profiles',
    body: z.object({ repoId: z.string().min(1), key: z.string().min(1), config: sandboxProfileConfigSchema }),
    response: z.object({ success: ok }),
  },
  updateSandboxProfile: {
    method: 'PUT',
    path: '/sandbox-profiles/:key',
    params: profileKey,
    body: z.object({ config: sandboxProfileConfigSchema }),
    response: z.object({ success: ok }),
  },
  /** Answers 204. */
  resetSandboxProfile: {
    method: 'POST',
    path: '/sandbox-profiles/:key/reset',
    params: profileKey,
    response: noContent,
  },
  /**
   * Answers 204. Switching a profile on or off takes a Claw org admin's passkey for exactly that, which the Environments
   * page asks for and sends in the `x-claw-admin-passkey` header: Spaces passes it on to claw-auth unchanged, and
   * claw-auth's data plane checks it. 403 without one, or for one it refuses; 404 for a profile the workspace doesn't
   * have.
   */
  setSandboxProfileEnabled: {
    method: 'POST',
    path: '/sandbox-profiles/:key/enabled',
    params: profileKey,
    body: z.object({ enabled: z.boolean() }),
    response: noContent,
  },
  /** Answers 204. */
  removeChannelRepository: {
    method: 'DELETE',
    path: '/channels/:channelId/repositories/:repoId',
    params: z.object({ channelId: z.string(), repoId: z.string() }),
    response: noContent,
  },
  /** Answers 204. */
  setArtifactArchived: {
    method: 'POST',
    path: '/channels/:channelId/artifacts/:canvasId/archive',
    params: z.object({ channelId: z.string(), canvasId: z.string() }),
    body: setSdlcArtifactArchivedSchema,
    response: noContent,
  },
  listVcsCredentials: {
    method: 'GET',
    path: '/vcs/credentials',
    response: z.object({ success: ok, credentials: z.array(z.unknown()) }),
  },
  listVcsProviders: {
    method: 'GET',
    path: '/vcs/providers',
    response: z.object({ success: ok, providers: z.array(z.object({ provider: z.string(), host: z.string() })) }),
  },
  /** Answers 201. */
  createVcsCredential: {
    method: 'POST',
    path: '/vcs/credentials',
    body: createSdlcVcsCredentialSchema,
    response: z.object({ success: ok, credential: z.unknown() }),
  },
  updateVcsCredential: {
    method: 'PATCH',
    path: '/vcs/credentials/:credentialId',
    params: credentialId,
    body: updateSdlcVcsCredentialSchema,
    response: z.object({ success: ok, credential: z.unknown() }),
  },
  validateVcsCredential: {
    method: 'POST',
    path: '/vcs/credentials/:credentialId/validate',
    params: credentialId,
    response: z.object({ success: ok, credential: z.unknown() }),
  },
  /** Answers 204. */
  deleteVcsCredential: {
    method: 'DELETE',
    path: '/vcs/credentials/:credentialId',
    params: credentialId,
    response: noContent,
  },
  /** Project access is the gate, not hub membership. */
  listProjectRepositories: {
    method: 'GET',
    path: '/projects/:projectId/repositories',
    params: z.object({ projectId: z.string() }),
    response: z.object({ success: ok, repositories: z.array(z.unknown()) }),
  },
  /** `q` is cut to 120 characters; `provider` and `host` pick the credential's scope. */
  searchProjectRepositories: {
    method: 'GET',
    path: '/projects/:projectId/repositories/search',
    params: z.object({ projectId: z.string() }),
    query: z.object({
      q: z.string().optional(),
      provider: sdlcVcsProviderSchema,
      host: z.string().trim().toLowerCase().min(1),
    }),
    response: z.object({ success: ok, repositories: z.array(z.unknown()) }),
  },
  checkRepositoryAccess: {
    method: 'POST',
    path: '/repositories/:repoId/access-check',
    params: repoId,
    body: checkSdlcRepositoryAccessSchema,
    response: z.object({
      success: ok,
      status: z.string(),
      errorMessage: z.string().nullable(),
      capabilities: z.array(z.unknown()),
    }),
  },
  /** `limit` defaults to 20 when it is not a number. */
  listRepositoryContexts: {
    method: 'GET',
    path: '/repositories/context',
    query: z.object({ q: z.string().optional(), limit: z.string().optional() }),
    response: z.object({ success: ok, contexts: z.array(z.unknown()) }),
  },
  /** `context` is null when the caller cannot see the hub or the conversation (403, 404, 409). */
  channelContext: {
    method: 'GET',
    path: '/channels/:channelId/context',
    params: channelId,
    query: z.object({ conversationId: z.string().optional(), threadConversationId: z.string().optional() }),
    response: z.object({ success: ok, context: z.unknown() }),
  },
  channelNavTarget: {
    method: 'GET',
    path: '/channels/:channelId/nav-target',
    params: channelId,
    query: z.object({ conversationId: z.string().min(1), messageId: z.string().min(1).optional() }),
    response: z.object({ success: ok, target: z.unknown() }),
  },
  repositoryContext: {
    method: 'GET',
    path: '/repositories/:repoId/context',
    params: repoId,
    query: z.object({ conversationId: z.string().optional() }),
    response: z.object({ success: ok, context: z.unknown() }),
  },
  /** Answers 201. `channelId` is optional; any non-string value is ignored. */
  createLink: {
    method: 'POST',
    path: '/repositories/:repoId/links',
    params: repoId,
    body: createSdlcLinkSchema.extend({ channelId: z.unknown().optional() }),
    response: z.object({ success: ok, link: z.unknown() }),
  },
  /** Answers 204. */
  deleteLink: {
    method: 'DELETE',
    path: '/repositories/:repoId/links/:linkId',
    params: z.object({ repoId: z.string(), linkId: z.string() }),
    response: noContent,
  },
});
