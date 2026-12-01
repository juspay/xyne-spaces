import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Xyne AI (/xyne-ai): Ask AI on the claw service ──
// Not moved (still Express in routes/xyneAI.ts): POST '' and GET /v2/conversations/:convId/live
// (SSE streams), and the rate-limited /v2/chat-projects* and /v2/design-shares* routes.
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

const channelAgent = z.object({
  id: z.string(),
  name: z.string(),
  agentSlug: z.string(),
  description: z.string().nullish(),
});

/** `/xyne-ai`: Ask AI. Key order is the mount order. */
export const xyneAi = route('/xyne-ai', {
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
    query: z.object({
      allAgents: anyQueryValue,
      agentSlug: anyQueryValue,
      q: anyQueryValue,
      limit: anyQueryValue,
      cursor: anyQueryValue,
      projectId: anyQueryValue,
    }),
    response: known({
      success: z.boolean(),
      data: z.array(conversationSummary),
      nextCursor: z.string().nullable().optional(),
      agents: z.array(known({ slug: z.string(), count: z.number() })).optional(),
      projectCounts: z.record(z.string(), z.number()).optional(),
    }),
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
