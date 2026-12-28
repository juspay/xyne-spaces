import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Xyne AI (/xyne-ai): Ask AI on the claw service ──
// The Ask AI run (POST '') and the live re-attach (GET /v2/conversations/:convId/live) answer
// server-sent events (`stream: true`); their JSON answers are only refusals (ContractError).
//
// Most answers here are claw-auth's JSON passed through unchanged, so they are loose objects:
// the fields this backend knows are listed, and anything else claw-auth adds is kept.

/** A free-form query value the handler type-checks itself (Express may give a string or an array). */
const anyQueryValue = z.unknown().optional();
/** A body field the handler checks itself, answering its own 400. */
const anyField = z.unknown().optional();

/**
 * An object that keeps every key claw-auth sends (nothing is stripped), typed as just the fields
 * listed, so the service's interfaces (no index signature) can be returned as they are.
 */
function known<S extends z.core.$ZodShape>(shape: S): z.ZodType<z.output<z.ZodObject<S>>> {
  return z.looseObject(shape) as unknown as z.ZodType<z.output<z.ZodObject<S>>>;
}

const agentSlugQuery = z.object({ agentSlug: z.string().optional() });

const convIdParams = z.object({ convId: z.string() });
const artifactIdParams = z.object({ id: z.string() });

/** Upstream answer with a `success` flag and whatever claw-auth sends besides. */
const clawAnswer = known({ success: z.boolean() });
const clawArtifactAnswer = known({ success: z.boolean(), artifact: z.unknown() });

const previewTurn = z.object({
  role: z.string(),
  name: z.string(),
  userId: z.string().nullable(),
  content: z.string(),
});

const conversationSummary = known({
  rowId: z.string(),
  conversationId: z.string(),
  title: z.string(),
  titleGenerated: z.boolean().optional(),
  pinned: z.boolean().optional(),
  messageCount: z.number(),
  lastMessageAt: z.string(),
  agentSlug: z.string(),
  agentSlugs: z.array(z.string()),
  projectId: z.string().nullable().optional(),
});

const accessibleAgent = z.object({
  slug: z.string(),
  name: z.string(),
  color: z.string(),
  description: z.string().nullish(),
  tools: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  subagents: z.array(z.string()).optional(),
  kbScope: z.enum(['COLLECTIONS', 'USER']).optional(),
  collections: z
    .array(z.object({ collectionId: z.string(), fileId: z.string().nullable(), rootCollectionId: z.string() }))
    .optional(),
  instantAgent: z.boolean().optional(),
  botUserId: z.string().optional(),
});

const agentModel = known({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  provider: z.literal('local-harness').optional(),
  harness: z.string().optional(),
  deviceName: z.string().optional(),
  recommended: z.boolean().optional(),
});

/** A chat project (a folder of conversations), as claw-auth answers it. */
const chatProject = known({
  id: z.string(),
  ownerUserId: z.string(),
  orgId: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  instructions: z.string(),
  instructionsEnabled: z.boolean(),
  spacesProjectId: z.string().nullable(),
  defaultAgentSlug: z.string().nullable(),
  sortOrder: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Present on list, create and get. */
  chatCount: z.number().optional(),
  /** Present on get only. */
  conversationIds: z.array(z.string()).optional(),
});
const chatProjectAnswer = known({ success: z.boolean(), data: chatProject });
const projectIdParams = z.object({ projectId: z.string() });

/** A published design share, as claw-auth answers it. */
const designShare = known({
  id: z.string(),
  title: z.string(),
  attachmentId: z.string(),
  conversationId: z.string(),
  sharePath: z.string(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  viewCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const channelAgent = z.object({
  id: z.string(),
  name: z.string(),
  agentSlug: z.string(),
  description: z.string().nullish(),
});

const conversationsParams = z.object({
  allAgents: anyQueryValue,
  agentSlug: anyQueryValue,
  q: anyQueryValue,
  limit: anyQueryValue,
  cursor: anyQueryValue,
  projectId: anyQueryValue,
});

const conversationsAnswer = known({
  success: z.boolean(),
  data: z.array(conversationSummary),
  nextCursor: z.string().nullable().optional(),
  agents: z.array(known({ slug: z.string(), count: z.number() })).optional(),
  projectCounts: z.record(z.string(), z.number()).optional(),
});

/** `/xyne-ai`: Ask AI. Key order is the mount order. */
export const xyneAi = route('/xyne-ai', {
  /**
   * Run Ask AI: server-sent events (claw's run, then `end`). The handler validates the body
   * (400 'Invalid input' with the field errors).
   */
  query: {
    method: 'POST',
    path: '',
    body: z.unknown(),
    stream: true,
    response: z.never(),
  },
  /** A read-only preview of an agent conversation before it is shared to a channel. */
  agentConversationPreview: {
    method: 'GET',
    path: '/agent-conversation-preview',
    query: z.object({ agentSlug: anyQueryValue, sourceConversationId: anyQueryValue }),
    response: z.object({
      messageCount: z.number(),
      turns: z.array(previewTurn),
      previewTruncated: z.boolean(),
      tipMessageId: z.string().nullable(),
    }),
  },
  /** 👍/👎 on a JAF trace, sent to Langfuse. The handler validates the body (400 'Invalid input'). */
  feedback: {
    method: 'POST',
    path: '/feedback',
    body: z.object({ traceId: anyField, value: anyField }),
    response: z.object({ success: z.literal(true) }),
  },
  /** Capability flags for the Ask AI UI. */
  config: {
    method: 'GET',
    path: '/config',
    response: z.object({
      webSearchAccessible: z.boolean(),
      deepResearchAccessible: z.boolean(),
      version: z.literal('v2'),
      v2Enabled: z.literal(true),
    }),
  },
  /** Approve or decline a pending write action (human-in-the-loop). */
  action: {
    method: 'POST',
    path: '/v2/action',
    body: z.object({
      sessionId: anyField,
      actionId: anyField,
      approved: anyField,
      params: anyField,
      serverType: anyField,
      tool: anyField,
      signature: anyField,
    }),
    response: known({
      success: z.boolean(),
      data: known({ content: z.string() }).optional(),
      error: z.string().optional(),
    }),
  },
  /** Cancel an in-flight Ask AI run. */
  cancel: {
    method: 'POST',
    path: '/v2/cancel/:sessionId',
    params: z.object({ sessionId: z.string() }),
    response: z.object({ success: z.literal(true), sessionId: z.string(), status: z.string() }),
  },
  /** The user's AI conversations (allAgents=1: paged across agents; else one agent's whole list). */
  conversations: {
    method: 'GET',
    path: '/v2/conversations',
    query: conversationsParams,
    response: conversationsAnswer,
  },
  /** `conversations` with its parameters in the body, so the words never land in a URL. */
  searchConversations: {
    method: 'POST',
    path: '/v2/conversations/search',
    body: conversationsParams,
    response: conversationsAnswer,
  },
  conversationMessages: {
    method: 'GET',
    path: '/v2/conversations/:convId/messages',
    params: convIdParams,
    query: z.object({ agentSlug: z.string().optional(), scope: anyQueryValue }),
    response: known({
      success: z.boolean(),
      data: z.unknown(),
      toolInvocations: z.array(z.unknown()).optional(),
      invocationsByMsgId: z.record(z.string(), z.array(z.unknown())).optional(),
      runByMsgId: z.record(z.string(), z.string()).optional(),
      ratingByMsgId: z
        .record(z.string(), known({ rating: z.enum(['up', 'down']).nullable(), comment: z.string().nullable() }))
        .optional(),
    }),
  },
  /** The debugger bundle, forwarded untouched (its shape is xyne-claw's). */
  /** Server-sent events: claw-auth's live stream of an in-flight run, passed through as sent. */
  conversationLive: {
    method: 'GET',
    path: '/v2/conversations/:convId/live',
    params: convIdParams,
    query: z.object({ agentSlug: anyQueryValue, scope: anyQueryValue }),
    stream: true,
    response: z.never(),
  },
  conversationDebug: {
    method: 'GET',
    path: '/v2/conversations/:convId/debug',
    params: convIdParams,
    query: z.object({ agentSlug: z.string().optional(), limit: anyQueryValue, before: anyQueryValue }),
    response: known({ success: z.boolean(), data: z.record(z.string(), z.unknown()) }),
  },
  conversationArtifacts: {
    method: 'GET',
    path: '/v2/conversations/:convId/artifacts',
    params: convIdParams,
    response: known({ success: z.boolean(), artifacts: z.array(z.unknown()) }),
  },
  artifact: {
    method: 'GET',
    path: '/v2/artifacts/:id',
    params: artifactIdParams,
    response: clawArtifactAnswer,
  },
  artifactUpdate: {
    method: 'PATCH',
    path: '/v2/artifacts/:id',
    params: artifactIdParams,
    body: z.object({ title: anyField, pinned: anyField, status: anyField }),
    response: clawArtifactAnswer,
  },
  artifactComments: {
    method: 'GET',
    path: '/v2/artifacts/:id/comments',
    params: artifactIdParams,
    response: z.record(z.string(), z.unknown()),
  },
  /** 201 with claw-auth's answer. */
  artifactCommentAdd: {
    method: 'POST',
    path: '/v2/artifacts/:id/comments',
    params: artifactIdParams,
    body: z.object({ body: anyField, anchor: anyField }),
    response: z.record(z.string(), z.unknown()),
  },
  artifactCommentResolve: {
    method: 'PATCH',
    path: '/v2/artifacts/:id/comments/:commentId',
    params: z.object({ id: z.string(), commentId: z.string() }),
    body: z.object({ resolved: anyField }),
    response: z.record(z.string(), z.unknown()),
  },
  /** 👍/👎 (+ comment) for the run that produced an assistant message. */
  rateMessage: {
    method: 'POST',
    path: '/v2/messages/:messageId/rate',
    params: z.object({ messageId: z.string() }),
    body: z.object({ rating: anyField, comment: anyField }),
    response: clawAnswer,
  },
  /** Saves turns Buddy answered on screen into the history. The handler validates the body. */
  conversationNotes: {
    method: 'POST',
    path: '/v2/conversations/:convId/notes',
    params: convIdParams,
    query: agentSlugQuery,
    body: z.object({ turns: anyField, parentId: anyField }),
    response: known({
      success: z.boolean(),
      conversationId: z.string(),
      parentId: z.string().nullable(),
      messageIds: z.array(z.string()),
    }),
  },
  /** Rename, pin or file a conversation. The handler validates the body. */
  conversationUpdate: {
    method: 'PATCH',
    path: '/v2/conversations/:convId',
    params: convIdParams,
    query: agentSlugQuery,
    body: z.object({ title: anyField, pinned: anyField, projectId: anyField }),
    response: known({
      success: z.boolean(),
      data: known({
        title: z.string().nullable(),
        pinned: z.boolean(),
        projectId: z.string().nullable().optional(),
      }),
    }),
  },
  conversationDelete: {
    method: 'DELETE',
    path: '/v2/conversations/:convId',
    params: convIdParams,
    query: agentSlugQuery,
    response: known({ success: z.boolean(), data: known({ deleted: z.number() }) }),
  },
  /** The attachment's bytes, with claw-auth's Content-Type / Content-Disposition. */
  attachmentDownload: {
    method: 'GET',
    path: '/v2/attachments/:attachmentId/download',
    params: z.object({ attachmentId: z.string() }),
    file: true,
    response: z.never(),
  },
  // Chat projects (rate-limited: chatProjectsLimiter). `reorder` comes before `/:projectId`.
  // The bodies are forwarded to claw-auth, which validates them; reorder's is checked by the handler.
  chatProjects: {
    method: 'GET',
    path: '/v2/chat-projects',
    response: known({ success: z.boolean(), data: z.array(chatProject) }),
  },
  /** 201 with the created project. */
  chatProjectCreate: {
    method: 'POST',
    path: '/v2/chat-projects',
    body: z.unknown(),
    response: chatProjectAnswer,
  },
  chatProjectsReorder: {
    method: 'PUT',
    path: '/v2/chat-projects/reorder',
    body: z.unknown(),
    response: known({ success: z.boolean(), data: known({ reordered: z.number() }) }),
  },
  chatProject: {
    method: 'GET',
    path: '/v2/chat-projects/:projectId',
    params: projectIdParams,
    response: chatProjectAnswer,
  },
  chatProjectUpdate: {
    method: 'PATCH',
    path: '/v2/chat-projects/:projectId',
    params: projectIdParams,
    body: z.unknown(),
    response: chatProjectAnswer,
  },
  chatProjectDelete: {
    method: 'DELETE',
    path: '/v2/chat-projects/:projectId',
    params: projectIdParams,
    response: known({ success: z.boolean(), data: known({ id: z.string(), deleted: z.boolean() }) }),
  },
  // Design shares (rate-limited: designSharesLimiter). The handler validates the publish body.
  designSharePublish: {
    method: 'POST',
    path: '/v2/design-shares',
    body: z.unknown(),
    response: known({ success: z.boolean(), data: designShare }),
  },
  designShare: {
    method: 'GET',
    path: '/v2/design-shares/conversation/:convId',
    params: convIdParams,
    response: known({ success: z.boolean(), data: designShare.nullable() }),
  },
  designShareRevoke: {
    method: 'DELETE',
    path: '/v2/design-shares/:shareId',
    params: z.object({ shareId: z.string() }),
    response: known({ success: z.boolean() }),
  },
  /** Every claw agent the user can use. */
  agents: {
    method: 'GET',
    path: '/agents',
    response: z.object({ success: z.boolean(), data: z.array(accessibleAgent) }),
  },
  /** Models the agent's LiteLLM key (or the platform list) can serve, for the model picker. */
  agentModels: {
    method: 'GET',
    path: '/agents/:slug/models',
    params: z.object({ slug: z.string() }),
    response: z.object({
      success: z.boolean(),
      data: z.array(agentModel),
      defaultModel: z.string().nullable(),
      pinProvider: z.enum(['litellm', 'spaces']),
      recommendedId: z.string().optional(),
      defaultModelName: z.string().nullable().optional(),
    }),
  },
  /** 202 at once; the agent is warmed in the background. */
  agentWarm: {
    method: 'POST',
    path: '/agents/:slug/warm',
    params: z.object({ slug: z.string() }),
    response: z.object({ success: z.literal(true) }),
  },
  /** The claw agents in a channel the caller belongs to. */
  channelAgents: {
    method: 'GET',
    path: '/channel-agents/:channelId',
    params: z.object({ channelId: z.string() }),
    response: z.object({ agents: z.array(channelAgent) }),
  },
});
