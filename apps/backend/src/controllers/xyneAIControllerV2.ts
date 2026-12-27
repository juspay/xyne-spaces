import type { Response } from 'express';
import { z } from 'zod';
import { DEFAULT_CLAW_AGENT_SLUG, SDLC_MEMBERSHIP_RELATION } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller, file, stream } from '@/framework/api';
import { config } from '@/config/env';
import { chatProjectsLimiter, designSharesLimiter } from '@/middleware/rateLimiters';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { getOtelTraceId } from '@/agents/llmClient';
import {
  getAskAIQueriesTotal,
  getAskAIQueryDuration,
  getAskAIContextChannels,
  getAskAIFeedbackTotal,
} from '@/services/otel';
import {
  browserRunHeaders,
  runClawAgentStream,
  cancelClawAgentRun,
  listClawConversations,
  getClawConversationMessages,
  listClawConversationArtifacts,
  getClawConversationArtifact,
  updateClawConversationArtifact,
  clawArtifactComments,
  addClawArtifactComment,
  resolveClawArtifactComment,
  rateClawRun,
  streamClawConversationLive,
  getClawDebugArtifacts,
  approveClawAction,
  ClawActionRefusedError,
  downloadClawAttachment,
  fetchClawAttachmentThumbnail,
  listAccessibleClawAgents,
  listClawAgentModels,
  warmClawAgent,
  deleteClawConversation,
  patchClawConversation,
  saveClawConversationNotes,
  ClawNotesError,
  ClawRequestError,
  CMDK_ANSWER_AGENT_SLUG,
  listClawChatProjects,
  createClawChatProject,
  getClawChatProject,
  updateClawChatProject,
  deleteClawChatProject,
  reorderClawChatProjects,
  publishClawDesignShare,
  getClawDesignShare,
  revokeClawDesignShare,
  type ClawRunRequest,
  type ClawChatProjectInput,
} from '@/services/clawAgentService';
import { buildCmdkAnswerContext } from '@/services/cmdkAnswer/context';
import { attachXyneAiFlowToken } from '@/apps/core/flowToken';
import { resolveAuthorizedSdlcLinkedContext } from '@/sdlc/SdlcLinkedContextResolver';
import type { UnreadableText } from '@/services/encryption/egress';
import {
  buildSdlcAskAiContext,
  resolveSdlcAskAiSelectedArtifact,
} from '@/sdlc/sdlcAskAiContext';

const emptyToUndefined = (val: unknown) => (val === '' ? undefined : val);

// Research context schema - selected product or repository from frontend
const ResearchContextSchema = z.object({
  type: z.enum(['product', 'repository']),
  id: z.string().min(1).optional(),
  name: z.string().min(1),
});

const ApprovedActionSchema = z
  .object({
    tool: z.string().min(1).max(200),
    result: z.string().max(20_000).optional(),
    error: z.string().max(2_000).optional(),
  })
  .refine((action) => action.result !== undefined || action.error !== undefined, {
    message: 'approvedAction needs a result or an error',
  });

// Selection context schema - selected text from canvas.
// `canvas_view_access_id` / `canvasViewAccessId` are legacy aliases for
// canvas_id accepted for backward compatibility with clients that predate
// XYNE-17290. At least one must be provided; the newer name wins if multiple
// are set.
const SelectionContextSchema = z
  .object({
    canvas_id: z.string().min(1).optional(),
    canvasId: z.string().min(1).optional(),
    canvas_view_access_id: z.string().min(1).optional(),
    canvasViewAccessId: z.string().min(1).optional(),
    selected_text: z.string().min(1),
    canvas_title: z.string().optional(),
  })
  .refine(
    (ctx) =>
      Boolean(ctx.canvas_id || ctx.canvasId || ctx.canvas_view_access_id || ctx.canvasViewAccessId),
    { message: 'canvas_id is required', path: ['canvas_id'] }
  );

// Attached context item schema - for Add Context feature.
// `collection`/`folder`/`file` items all arrive as ordinary entries in this
// list — the dashboard already knows each one's cuid + name client-side.
// `message`/`user`/`attachment` (a Spaces message, a person, a file shared in
// a conversation) come from the composer's @ picker; claw-auth resolves them.
// `app` is an artifact app from the context picker; claw-auth checks the
// user can read it.
const AttachedContextItemSchema = z.object({
  type: z.enum([
    'channel',
    'ticket',
    'canvas',
    'call',
    'app',
    'activity',
    'collection',
    'file',
    'folder',
    'local-folder',
    'message',
    'user',
    'attachment',
  ]),
  id: z.string().min(1),
  title: z.string().min(1),
  threadId: z.string().optional(),
  // Canvas items only — claw-auth labels a recording's notes vs its AI summary.
  canvasRole: z.enum(['call-notes', 'call-summary']).optional(),
  // Activity-specific fields
  eventName: z.string().optional(),
  eventCategory: z.string().optional(),
  timestamp: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  relatedData: z.record(z.string(), z.unknown()).optional(),
});

// Attached context schema
const AttachedContextSchema = z.array(AttachedContextItemSchema).optional();

/** Base64url length of the largest sealed task accepted (256 KB). */
const MAX_SEALED_TASK_LENGTH = 256 * 1024;

/**
 * The typed text sealed in the browser for Claw's data plane: the key it was sealed to, the
 * browser's one-time public key and the box, each base64url text. Never opened here.
 */
const SealedTaskSchema = z.strictObject({
  keyId: z.string().min(1),
  epk: z.string().min(1),
  sealed: z.string().min(1).max(MAX_SEALED_TASK_LENGTH),
});

// Request validation schema
const XyneAIRequestSchemaV2 = z.object({
  query: z.string().min(1, 'Query cannot be empty'),
  sessionId: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  session_id: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  channelIds: z.array(z.string().min(1)).default([]),
  channel_ids: z.array(z.string().min(1)).default([]),
  conversationId: z.preprocess(emptyToUndefined, z.string().optional()),
  conversation_id: z.preprocess(emptyToUndefined, z.string().optional()),
  canvasId: z.string().optional(),
  canvas_id: z.string().optional(),
  // Legacy aliases for canvasId (pre-XYNE-17290). Merged into canvasId below.
  canvasViewAccessId: z.string().optional(),
  canvas_view_access_id: z.string().optional(),
  selectionContexts: z.array(SelectionContextSchema).optional(),
  createCanvasEnabled: z.boolean().optional().default(false),
  create_canvas_enabled: z.boolean().optional().default(false),
  webSearchEnabled: z.boolean().optional().default(false),
  web_search_enabled: z.boolean().optional().default(false),
  deepResearchEnabled: z.boolean().optional().default(false),
  deep_research_enabled: z.boolean().optional().default(false),
  // Single search + single answer pass instead of the full agentic tool
  // loop — see xyne-claw-auth's run-stream.ts POST / instant branch. Single
  // word, so camelCase and snake_case are identical — no dual key needed
  // (unlike webSearchEnabled/web_search_enabled above).
  instant: z.boolean().optional().default(false),
  // cmd+K: the palette tab the `cmdk-answer` agent searches before answering.
  tab: z.string().max(40).optional(),
  // Per-run thinking level from the composer's dropdown. Absent = the agent's
  // configured default (modelSettings.thinkingLevel or provider default).
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high']).optional(),
  speed: z.enum(['fast', 'standard']).optional(),
  approvedAction: ApprovedActionSchema.optional(),
  studioMode: z.literal('design').optional(),
  sandboxMode: z.enum(['local', 'remote', 'container']).optional(),
  designArtifactAttachmentId: z.string().min(1).max(200).optional(),
  designSelection: z.unknown().optional(),
  pageSelection: z.unknown().optional(),
  openItems: z.unknown().optional(),
  researchContext: ResearchContextSchema.optional().nullable(),
  research_context: ResearchContextSchema.optional().nullable(),
  attachments: z
    .array(
      z.object({
        id: z.string().optional(),
        data: z.string().optional(),
        mimeType: z.string().optional().default('application/octet-stream'),
        mime_type: z.string().optional(),
        filename: z.string().optional(),
        downloadUrl: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
      })
    )
    .transform((arr) =>
      arr?.map((att) => ({
        ...att,
        mimeType: att.mimeType || att.mime_type || 'application/octet-stream',
      }))
    )
    .optional(),
  messageAttachmentIds: z.array(z.string().min(1)).optional(),
  // Branching: same names the JAF (v1) path uses, so the dashboard composes
  // requests identically for both backends. `parentMessageId` plays two
  // roles, disambiguated by the `isRegenerate` / `isEditUserMessage` flags:
  //   - normal send:      tree parent the new user msg attaches under
  //   - regenerate:       id of the user message being replayed
  //   - edit-user:        id of the user message being replaced (the
  //                       original); the new sibling lives under the same
  //                       parentAssistantMessageId.
  //
  // The xyneAIStream web worker serializes branching params in snake_case
  // (matches `parent_message_id`, `is_regenerate`, etc.). Zod's default is
  // to STRIP unknown keys — without the snake_case aliases below, every
  // branching flag was dropped at the schema layer and never reached
  // claw-auth (so regen/edit silently behaved like normal sends).
  parentMessageId: z.string().optional(),
  parent_message_id: z.string().optional(),
  parentAssistantMessageId: z.string().optional(),
  parent_assistant_message_id: z.string().optional(),
  editedUserMessageId: z.string().optional(),
  edited_user_message_id: z.string().optional(),
  isRegenerate: z.boolean().optional().default(false),
  is_regenerate: z.boolean().optional().default(false),
  isEditUserMessage: z.boolean().optional().default(false),
  is_edit_user_message: z.boolean().optional().default(false),
  canvasIds: z.array(z.string().min(1)).optional(),
  canvas_ids: z.array(z.string().min(1)).optional(),
  ticketIds: z.array(z.string().min(1)).optional(),
  ticket_ids: z.array(z.string().min(1)).optional(),
  callIds: z.array(z.string().min(1)).optional(),
  call_ids: z.array(z.string().min(1)).optional(),
  attachedContext: AttachedContextSchema,
  attached_context: AttachedContextSchema,
  displayQuery: z.string().optional(),
  draftMode: z.boolean().optional().default(false),
  provider: z.enum(['spaces', 'copilot', 'claude', 'codex']).optional().default('spaces'),
  /** Per-run model pin from the composer's model picker. Rides the agent's
   *  shared LiteLLM credential, so it names a model from that key's own
   *  /v1/models list (see GET /agents/:slug/models). claw-auth re-validates and
   *  no-ops the pin when it can't serve it, so an unservable id can't silently
   *  swap the model. */
  model: z.string().min(1).optional(),
  /** Which provider the model pin rides: "litellm" = the agent's shared
   *  LiteLLM credential, "spaces" = the keyless platform provider (the models
   *  endpoint's pinProvider says which). Defaults to "litellm" for old
   *  clients. */
  modelProvider: z.enum(['litellm', 'spaces', 'local-harness']).optional(),
  agentSlug: z.string().optional().default(DEFAULT_CLAW_AGENT_SLUG),
  // A turn whose typed text is sealed for Claw's data plane: relayed to claw-auth as sent.
  sealedTask: SealedTaskSchema.optional(),
  // The sealed text's command (`/design`), relayed beside the box.
  command: z.string().max(64).optional(),
});

/** A sealed turn: the box stands in for `query`, which only the cmd+K answer agent still sends. */
const XyneAISealedRequestSchemaV2 = XyneAIRequestSchemaV2.extend({
  query: z.string().optional(),
});

/** The request's schema: `query` is required unless the turn carries a sealed task. */
function askAiRequestSchema(body: unknown) {
  const sealed =
    typeof body === 'object' && body !== null && (body as { sealedTask?: unknown }).sealedTask !== undefined;
  return sealed ? XyneAISealedRequestSchemaV2 : XyneAIRequestSchemaV2;
}

// Feedback request validation schema
// claw-auth checks the limits again; these stop an oversized body at the edge.
const ConversationNotesSchema = z.object({
  turns: z
    .array(
      z.object({
        request: z.string().trim().min(1).max(4000),
        reply: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(5),
  /** The reply the user is on, so the notes follow it; claw-auth falls back to the latest. */
  parentId: z.string().max(64).optional(),
});

const FeedbackRequestSchema = z.object({
  traceId: z.string().min(1, 'traceId is required'),
  value: z.enum(['LIKE', 'DISLIKE'], {
    error: (issue) => (issue.input === undefined ? 'value must be LIKE or DISLIKE' : undefined),
  }),
});

/**
 * Controller for Xyne AI v2 - delegates all claw operations to clawAgentService.
 */
/**
 * Upstream statuses that mean something to the caller and are safe to hand
 * back unchanged. Everything else is an upstream problem, reported as 503.
 *
 * A claw-auth 401 in particular must NOT reach the dashboard: its axios
 * interceptor treats any 401 as session expiry and fires
 * `/auth/refresh-session` plus a retry (services/clients/apiClient.ts), so a
 * rejected forwarded cookie would burn a refresh and leave misleading auth
 * logs for a Spaces session that is perfectly valid.
 */
const PASSTHROUGH_CLAW_STATUSES = new Set([400, 404, 409]);
const SCRIPT_CAPABLE_TYPE = /html|svg|xml/i;

const designShareBodySchema = z.object({
  attachmentId: z.string().trim().min(1).max(200),
  conversationId: z.string().trim().min(1).max(300),
  title: z.string().trim().max(160).optional(),
});

function clawStatusFor(error: unknown): number {
  return error instanceof ClawRequestError && PASSTHROUGH_CLAW_STATUSES.has(error.status)
    ? error.status
    : 503;
}

export class XyneAIControllerV2 {
  /**
   * GET /api/xyne-ai/config
   * Public capability flags for the Ask AI UI. (Re-homed from the removed
   * v1/v2 factory — Ask AI now always runs on claw.)
   */
  getConfig = controller(api.xyneAi.config, async () => ({
    webSearchAccessible: config.xyneAiExtended.url ? true : false,
    deepResearchAccessible: config.xyneAiExtended.url ? true : false,
    version: 'v2' as const,
    v2Enabled: true as const,
  }));

  /**
   * POST /api/xyne-ai
   * Main query endpoint - proxies to xyne-claw via clawAgentService.
   */
  query = controller(api.xyneAi.query, async (input) => {
    const parseResult = askAiRequestSchema(input.body).safeParse(input.body);
    if (!parseResult.success) {
      throw new ContractError(400, {
        error: 'Invalid input',
        details: parseResult.error.issues.map((e) => ({
          field: e.path.join('.'),
          message: e.message,
        })),
      });
    }

    const {
      query,
      sessionId,
      session_id,
      channelIds,
      channel_ids,
      conversationId,
      conversation_id,
      canvasId,
      canvas_id,
      canvasViewAccessId,
      canvas_view_access_id,
      createCanvasEnabled: createCanvasEnabledCC,
      create_canvas_enabled: createCanvasEnabledSC,
      webSearchEnabled: webSearchEnabledCC,
      web_search_enabled: webSearchEnabledSC,
      deepResearchEnabled: deepResearchEnabledCC,
      deep_research_enabled: deepResearchEnabledSC,
      instant,
      thinkingLevel,
      speed,
      approvedAction,
      studioMode,
      sandboxMode,
      designArtifactAttachmentId,
      designSelection,
      pageSelection,
      openItems,
      researchContext,
      research_context,
      attachments,
      messageAttachmentIds,
      parentMessageId: parentMessageIdCC,
      parent_message_id: parentMessageIdSC,
      parentAssistantMessageId: parentAssistantMessageIdCC,
      parent_assistant_message_id: parentAssistantMessageIdSC,
      editedUserMessageId: editedUserMessageIdCC,
      edited_user_message_id: editedUserMessageIdSC,
      isRegenerate: isRegenerateCC,
      is_regenerate: isRegenerateSC,
      isEditUserMessage: isEditUserMessageCC,
      is_edit_user_message: isEditUserMessageSC,
      canvasIds,
      canvas_ids,
      ticketIds,
      ticket_ids,
      callIds,
      call_ids,
      attachedContext,
      attached_context,
      draftMode,
      provider,
      model,
      modelProvider,
      agentSlug,
      tab,
      sealedTask,
      command,
    } = parseResult.data;

    // Use snake_case as fallback for camelCase (Web Worker sends snake_case)
    const effectiveSessionId = sessionId || session_id;
    const effectiveChannelIds = channelIds.length > 0 ? channelIds : channel_ids;
    let effectiveResearchContext = researchContext || research_context;
    const effectiveConversationId = conversationId || conversation_id;
    // Legacy pre-XYNE-17290 clients may still send canvasViewAccessId or
    // canvas_view_access_id — coalesce them into effectiveCanvasId.
    const effectiveCanvasId = canvasId || canvas_id || canvasViewAccessId || canvas_view_access_id;
    const effectiveAttachedContext = attachedContext || attached_context;
    const createCanvasEnabled = createCanvasEnabledCC || createCanvasEnabledSC;
    const webSearchEnabled = webSearchEnabledCC || webSearchEnabledSC;
    const deepResearchEnabled = deepResearchEnabledCC || deepResearchEnabledSC;

    // Snake-case fallback for IDs sent by Web Worker
    const effectiveCanvasIds = canvasIds?.length ? canvasIds : canvas_ids;
    const effectiveTicketIds = ticketIds?.length ? ticketIds : ticket_ids;
    const effectiveCallIds = callIds?.length ? callIds : call_ids;
    // Same snake-case fallback rationale for branching params — the worker
    // sends snake_case; HTTP callers may use either.
    const effectiveParentMessageId = parentMessageIdCC || parentMessageIdSC;
    const effectiveParentAssistantMessageId =
      parentAssistantMessageIdCC || parentAssistantMessageIdSC;
    const effectiveEditedUserMessageId = editedUserMessageIdCC || editedUserMessageIdSC;
    const effectiveIsRegenerate = isRegenerateCC || isRegenerateSC;
    const effectiveIsEditUserMessage = isEditUserMessageCC || isEditUserMessageSC;
    logger.info(
      `[XyneAIv2] Request context: ticketIds=${JSON.stringify(effectiveTicketIds)}, canvasIds=${JSON.stringify(effectiveCanvasIds)}, callIds=${JSON.stringify(effectiveCallIds)}, attachedContextCount=${effectiveAttachedContext?.length ?? 0}`
    );

    const reqUser = input.user;
    const userId = reqUser?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    const mode = draftMode ? 'draft' : 'ask';

    // Authorization check - verify user has access to ALL specified channels
    if (effectiveChannelIds.length > 0) {
      let accessibleChannelIds: string[];
      try {
        const userChannelAccess = await db.channelParticipant.findMany({
          where: {
            userId,
            channelId: { in: effectiveChannelIds },
          },
          select: { channelId: true },
        });
        accessibleChannelIds = userChannelAccess.map((c) => c.channelId);
      } catch (error) {
        throw this.queryFailure(error);
      }

      const inaccessibleChannels = effectiveChannelIds.filter(
        (id: string) => !accessibleChannelIds.includes(id)
      );

      if (inaccessibleChannels.length > 0) {
        logger.warn('[XyneAIv2] auth: forbidden channels', {
          flow: 'xyne-ai-v2',
          mode,
          userId,
          inaccessibleChannels,
        });
        throw new ContractError(403, {
          error: 'Forbidden: You do not have access to some channels',
          inaccessibleChannels,
        });
      }
    }

    // The client's cookie, transit key and device signature (which approves the run on the
    // data plane) are forwarded to claw-auth with the run.
    const clientHeaders = { cookie: input.headers.cookie, 'x-workspace-id': input.headers['x-workspace-id'], ...browserRunHeaders(input.headers) };

    return stream(async (res) => {
      try {
        let sdlcDashboardContext: UnreadableText | undefined;
        // Honour the caller's pinned repository; otherwise the hub's oldest membership,
        // which is exact whenever the hub covers one.
        const sdlcChannelId = effectiveChannelIds[0];
        const pinnedRepoId =
          effectiveResearchContext?.type === 'repository' ? effectiveResearchContext.id : null;
        const sdlcRepoId = sdlcChannelId
          ? ((
              await db.sdlcEntityLink.findFirst({
                where: {
                  channelId: sdlcChannelId,
                  targetType: 'REPOSITORY',
                  relationType: SDLC_MEMBERSHIP_RELATION,
                  ...(pinnedRepoId ? { targetId: pinnedRepoId } : {}),
                },
                orderBy: { createdAt: 'asc' },
                select: { targetId: true },
              })
            )?.targetId ?? null)
          : null;
        const sdlcRepo = sdlcRepoId
          ? await db.repo.findFirst({
              where: { id: sdlcRepoId },
              select: {
                id: true,
                name: true,
                canonicalUrl: true,
                url: true,
                projectId: true,
                workspaceId: true,
              },
            })
          : null;
        if (sdlcRepo) {
          if (!effectiveResearchContext) {
            effectiveResearchContext = {
              type: 'repository',
              id: sdlcRepo.id,
              name: sdlcRepo.name,
            };
          }
          const contextLinks = await db.sdlcEntityLink.findMany({
            where: { channelId: sdlcChannelId, relationType: 'CONTEXT' },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: { targetType: true, targetId: true },
          });
          const selectedCanvas = effectiveCanvasId
            ? await db.canvas.findFirst({
                where: { id: effectiveCanvasId, channelId: effectiveChannelIds[0] },
                select: {
                  id: true,
                  title: true,
                  sdlcArtifact: { select: { artifactType: true } },
                },
              })
            : undefined;
          const selectedArtifact = resolveSdlcAskAiSelectedArtifact(
            selectedCanvas
              ? {
                  id: selectedCanvas.id,
                  title: selectedCanvas.title,
                  artifactType: selectedCanvas.sdlcArtifact?.artifactType,
                }
              : selectedCanvas,
          );
          const linkedContext = sdlcRepo.workspaceId
            ? await resolveAuthorizedSdlcLinkedContext(db, contextLinks, userId, sdlcRepo.workspaceId)
            : [];
          // Membership points at the repository through the polymorphic targetId, so
          // no relation covers it: read the edges, then the repositories they name.
          const siblingLinks = await db.sdlcEntityLink.findMany({
            where: {
              channelId: sdlcChannelId,
              targetType: 'REPOSITORY',
              relationType: SDLC_MEMBERSHIP_RELATION,
              targetId: { not: sdlcRepo.id },
            },
            orderBy: { createdAt: 'asc' },
            select: { targetId: true },
          });
          const siblingRepos = siblingLinks.length
            ? await db.repo.findMany({
                where: { id: { in: siblingLinks.map((link) => link.targetId) } },
                select: { id: true, name: true, url: true, canonicalUrl: true },
              })
            : [];
          sdlcDashboardContext = buildSdlcAskAiContext({
            repo: {
              id: sdlcRepo.id,
              name: sdlcRepo.name,
              url: sdlcRepo.canonicalUrl || sdlcRepo.url,
            },
            otherRepos: siblingRepos.map((sibling) => ({
              id: sibling.id,
              name: sibling.name,
              url: sibling.canonicalUrl || sibling.url,
            })),
            channelId: effectiveChannelIds[0],
            linkedContext,
            ...(selectedArtifact ? { selectedArtifact } : {}),
          });
        }

        // Fetch user information for agent context
        const user = await db.user.findUnique({
          where: { id: userId },
          select: { id: true, name: true, email: true },
        });

        // Track metrics: context channels count
        getAskAIContextChannels().record(effectiveChannelIds.length);

        const startTime = Date.now();
        let status = 'success';

        logger.info('[XyneAIv2] stream invoke', {
          flow: 'xyne-ai-v2',
          mode,
          userId,
          sessionId: effectiveSessionId,
          conversationId: effectiveConversationId,
          channelCount: effectiveChannelIds.length,
          provider,
          agentSlug,
        });

        try {
          const cmdkAnswerContext =
            agentSlug === CMDK_ANSWER_AGENT_SLUG && reqUser?.workspaceId && query
              ? await buildCmdkAnswerContext(query, tab ?? 'all', {
                  userId,
                  workspaceId: reqUser.workspaceId,
                  ...(reqUser.role && { role: reqUser.role }),
                  ...(reqUser.orgRole && { orgRole: reqUser.orgRole }),
                  ...(reqUser.memberId && { memberId: reqUser.memberId }),
                })
              : null;

          // Build the ClawRunRequest
          const runReq: ClawRunRequest = {
            userId,
            spacesWorkspaceId: reqUser?.workspaceId,
            userName: user?.name || 'Unknown',
            userEmail: user?.email || '',
            // A sealed turn's text goes only as its box; cmd+K's plain query is for the search above.
            ...(sealedTask ? { sealedTask, ...(command && { command }) } : { query }),
            agentSlug,
            provider,
            // Build the pin here rather than forwarding a caller-supplied
            // agentConfig: claw-auth merges that over the agent's stored config,
            // and its platform-key strip covers secrets but NOT `tools` /
            // `subagents` / `outputFormat`. A bare model id can't reach those.
            ...(model && { providerOverride: { provider: modelProvider ?? 'litellm', model } }),
            conversationId: effectiveConversationId || '',
            channelId: effectiveChannelIds[0] || '',
            canvasIds: effectiveCanvasIds,
            ticketIds: effectiveTicketIds,
            callIds: effectiveCallIds,
            ...(effectiveCanvasId && { canvasId: effectiveCanvasId }),
            attachedContext: effectiveAttachedContext ?? [],
            attachments,
            messageAttachmentIds,
            webSearchEnabled,
            deepResearchEnabled,
            instant,
            // cmd+K: claw's answer-context searches for the tab the answer is shown on, run here as the user.
            ...(cmdkAnswerContext && { answerScope: cmdkAnswerContext.scope, answerContext: cmdkAnswerContext }),
            ...(thinkingLevel ? { thinkingLevel } : {}),
            ...(speed ? { speed } : {}),
            ...(approvedAction ? { approvedAction } : {}),
            ...(studioMode ? { studioMode } : {}),
            ...(sandboxMode ? { sandboxMode } : {}),
            ...(designArtifactAttachmentId ? { designArtifactAttachmentId } : {}),
            ...(designSelection !== undefined ? { designSelection } : {}),
            ...(pageSelection !== undefined ? { pageSelection } : {}),
            ...(openItems !== undefined ? { openItems } : {}),
            researchContext: effectiveResearchContext,
            ...(sdlcDashboardContext && { dashboardContext: sdlcDashboardContext }),
            createCanvasEnabled,
            // cmd+K shows one answer and takes no reply, so follow-up chips are never drawn.
            generateFollowUpSuggestions: agentSlug !== CMDK_ANSWER_AGENT_SLUG,
            // Neither cmd+K nor the compose subject helper puts its thread in the
            // chat list, so a generated name is a completion nobody can ever see.
            generateTitle: agentSlug !== CMDK_ANSWER_AGENT_SLUG && !draftMode,
            sessionId: effectiveSessionId,
            // Branching: forward intent + tree position to claw-auth. The
            // `parentMessageId` is the JAF/v1-shared name; here it doubles as
            // `parentUserMessageId` for regenerate (the user msg being
            // replayed) and as `parentAssistantMessageId` for normal sends
            // (the tree parent the new user attaches under). Edit-user uses
            // `editedUserMessageId` separately.
            isRegenerate: effectiveIsRegenerate,
            isEditUserMessage: effectiveIsEditUserMessage,
            ...(effectiveParentMessageId ? { parentMessageId: effectiveParentMessageId } : {}),
            ...(effectiveParentAssistantMessageId
              ? { parentAssistantMessageId: effectiveParentAssistantMessageId }
              : {}),
            ...(effectiveEditedUserMessageId
              ? { editedUserMessageId: effectiveEditedUserMessageId }
              : {}),
          };

          // Set SSE headers
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.setHeader('Content-Encoding', 'none');
          if (res.socket) res.socket.setNoDelay(true);
          res.flushHeaders();

          // Ping every 20s to prevent idle timeout
          const pingInterval = setInterval(() => {
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify({ type: 'ping' })}\n\n`);
              if (typeof (res as any).flush === 'function') (res as any).flush();
            }
          }, 20_000);

          // Tear down the upstream claw-auth fetch the moment the dashboard's
          // SSE connection drops (e.g. tab closed). Without this, claw-auth →
          // claw keep running, the `done` callback can race past us, and partial
          // state never reaches the message store. The explicit /cancel endpoint
          // is the well-behaved path; this is the safety net for raw disconnects.
          const upstreamAbort = new AbortController();
          const onClientClose = () => {
            if (!upstreamAbort.signal.aborted) upstreamAbort.abort();
          };
          res.on('close', onClientClose);

          try {
            // The signed-in user goes with the run, so Spaces mints its Claw user token and the run's Spaces
            // tools (the brain's included) call as this person, not as the agent.
            const result = await runClawAgentStream({ headers: clientHeaders, user: reqUser }, res, runReq, {
              signal: upstreamAbort.signal,
            });
            if (result.error) {
              status = 'error';
              res.write(`data: ${JSON.stringify({ type: 'error', error: result.error })}\n\n`);
            }
          } catch (streamError) {
            status = 'error';
            logger.error('[XyneAIv2] stream failed', {
              flow: 'xyne-ai-v2',
              mode,
              userId,
              sessionId: effectiveSessionId,
              conversationId: effectiveConversationId,
              durationMs: Date.now() - startTime,
              error: streamError,
            });
            const errorMessage =
              streamError instanceof Error ? streamError.message : String(streamError);
            res.write(`data: ${JSON.stringify({ type: 'error', error: errorMessage })}\n\n`);
          } finally {
            res.off('close', onClientClose);
            clearInterval(pingInterval);
          }

          // Always send the end event after all processing (success or handled error)
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type: 'end' })}\n\n`);
            if (!res.writableEnded) res.end();
          }
        } catch (unexpectedError) {
          status = 'error';
          logger.error('[XyneAIv2] unexpected error', unexpectedError);
          if (!res.writableEnded) {
            const errorMessage =
              unexpectedError instanceof Error ? unexpectedError.message : 'Unexpected error';
            res.write(`data: ${JSON.stringify({ type: 'error', error: errorMessage })}\n\n`);
            res.end();
          }
        } finally {
          try {
            const duration = Date.now() - startTime;
            getAskAIQueryDuration().record(duration, { status });
            getAskAIQueriesTotal().add(1, { status });
            logger.info('[XyneAIv2] query done', {
              flow: 'xyne-ai-v2',
              mode,
              userId,
              sessionId: effectiveSessionId,
              conversationId: effectiveConversationId,
              status,
              durationMs: duration,
            });
          } catch (metricsError) {
            logger.error('[XyneAIv2] Error recording metrics:', metricsError);
          }
        }
      } catch (error) {
        this.handleError(res, error, 'xyne-ai v2 query');
      }
    });
  });

  /** A failure before the stream starts: logged as handleError does, answered 500. */
  private queryFailure(error: unknown): ContractError {
    logger.error('Error in xyne-ai v2 query:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
    return new ContractError(500, { success: false, error: errorMessage });
  }

  /**
   * POST /api/xyne-ai/v2/cancel/:sessionId
   *
   * Stop an in-flight Ask AI v2 run. Forwards through claw-auth to claw, which
   * aborts the run's AbortController. Claw then emits a done frame with
   * status="cancelled" carrying partial assistant text + tool invocations, and
   * claw-auth's existing callback persists that partial state — so the
   * conversation reload still shows whatever was generated before the stop.
   */
  cancelRun = controller(api.xyneAi.cancel, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Authentication required' });
      }
      const sessionId = input.params.sessionId;
      if (!sessionId) {
        throw new ContractError(400, { error: 'sessionId is required' });
      }
      const result = await cancelClawAgentRun({ headers: input.headers }, userId, sessionId, input.user?.workspaceId);
      if (!result.success) {
        throw new ContractError(502, { success: false, error: result.error ?? 'Cancel failed' });
      }
      return { success: true as const, sessionId, status: result.status };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error in xyne-ai v2 cancel:', error);
      throw new ContractError(500, {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      });
    }
  });

  /**
   * POST /api/xyne-ai/feedback
   */
  feedback = controller(api.xyneAi.feedback, async (input) => {
    const parseResult = FeedbackRequestSchema.safeParse(input.body);
    if (!parseResult.success) {
      throw new ContractError(400, {
        error: 'Invalid input',
        details: parseResult.error.issues.map((e) => ({
          field: e.path.join('.'),
          message: e.message,
        })),
      });
    }

    const { traceId: jafTraceId, value } = parseResult.data;
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    try {
      const { secretKey, publicKey, baseUrl: langfuseBaseUrl } = config.langfuse;

      if (!secretKey || !publicKey) {
        logger.warn('[XyneAIv2] Langfuse credentials not configured');
        throw new ContractError(500, { error: 'Langfuse credentials not configured' });
      }

      const otelTraceId = getOtelTraceId(jafTraceId);
      if (!otelTraceId) {
        logger.warn(`[XyneAIv2] Could not find OTEL trace ID for JAF traceId: ${jafTraceId}`);
        throw new ContractError(404, {
          error: 'Trace not found',
          details: 'Could not find the corresponding OTEL trace ID. The trace may have expired.',
        });
      }

      const baseUrl = langfuseBaseUrl || 'https://periscope.breeze.in';
      const periscopeUrl = baseUrl.endsWith('/')
        ? `${baseUrl}api/public/scores`
        : `${baseUrl}/api/public/scores`;
      const authKey = `${publicKey}:${secretKey}`;

      logger.info(
        `[XyneAIv2] Submitting feedback to: ${periscopeUrl}, traceId: ${otelTraceId}, value: ${value}`
      );

      const response = await fetch(periscopeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(authKey).toString('base64')}`,
        },
        body: JSON.stringify({
          traceId: otelTraceId,
          name: 'XYNE_AI_FEEDBACK',
          value,
          dataType: 'CATEGORICAL',
          comment: 'Evaluation from the user',
          id: otelTraceId,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error(`[XyneAIv2] Failed to submit feedback: ${response.status} ${errorText}`);
        throw new ContractError(response.status, { error: 'Failed to submit feedback' });
      }

      getAskAIFeedbackTotal().add(1, { value });
      logger.info(`[XyneAIv2] Feedback submitted successfully for traceId: ${otelTraceId}`);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[XyneAIv2] Error submitting feedback:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  });

  /**
   * POST /api/xyne-ai/v2/action
   */
  handleActionApproval = controller(api.xyneAi.action, async (input) => {
    try {
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { success: false, error: 'Authentication required' });
      }

      const { sessionId, actionId, approved, params, serverType, tool, signature } = input.body as {
        sessionId?: string;
        actionId?: string;
        approved?: boolean;
        params?: Record<string, unknown>;
        serverType?: string;
        tool?: string;
        signature?: string;
      };
      const text = (value: unknown): string | undefined =>
        typeof value === 'string' && value ? value : undefined;
      // The agent that proposed the action (the one whose tool runs), the subagent whose
      // connection queued it, and the browser's device signature over the call: claw-auth hands
      // the signature to its data plane, which runs the write only if it matches.
      const agentSlug = text(input.body.agentSlug);
      const subagentId = text(input.body.subagentId);
      const deviceSignature = text(input.body.deviceSignature);
      // The Claw user claw-auth issued (and HMAC-signed) the action for, forwarded as issued:
      // claw-auth checks it against this session's Claw user.
      const issuedUserId = text(input.body.userId);

      if (!sessionId || !actionId) {
        throw new ContractError(400, { success: false, error: 'sessionId and actionId are required' });
      }
      if (agentSlug && !/^[\w-]{1,128}$/.test(agentSlug)) {
        throw new ContractError(400, { success: false, error: 'Invalid agentSlug' });
      }
      if (issuedUserId && !/^[\w.:@-]{1,256}$/.test(issuedUserId)) {
        throw new ContractError(400, { success: false, error: 'Invalid userId' });
      }

      return await approveClawAction(
        { headers: input.headers, userId, workspaceId: input.user!.workspaceId },
        {
          sessionId,
          actionId,
          approved,
          params,
          serverType,
          tool,
          signature,
          ...(issuedUserId ? { issuedUserId } : {}),
          ...(agentSlug ? { agentSlug } : {}),
          ...(subagentId ? { subagentId } : {}),
          ...(deviceSignature ? { deviceSignature } : {}),
        }
      );
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] approve-action error:', error);
      // claw-auth's refusals (proof missing or rejected) keep their 4xx; anything else is ours.
      throw new ContractError(error instanceof ClawActionRefusedError ? error.status : 500, { success: false, error: message });
    }
  });

  /**
   * GET /api/xyne-ai/v2/conversations
   * Query: allAgents=1 with agentSlug, q, limit, cursor (paged); without
   * allAgents, agentSlug (defaults to 'ask-ai') for the whole per-agent list.
   */
  listConversations = controller(api.xyneAi.conversations, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    // allAgents=1: every agent's chats in pages of 50 (agentSlug filters, cursor
    // continues). Without it: one agent's whole list (ask-ai by default) — the
    // shape older dashboard builds ask for. Titles are sealed: the browser searches them.
    const query = input.query as Record<string, unknown>;
    const param = (name: string): string | undefined =>
      typeof query[name] === 'string' && query[name] ? (query[name] as string) : undefined;
    const allAgents = query.allAgents === '1';

    try {
      return await listClawConversations(
        { headers: input.headers, userId },
        allAgents
          ? {
              agentSlug: param('agentSlug'),
              limit: param('limit'),
              cursor: param('cursor'),
              // `none` lists unfiled chats; any other value is a project id.
              projectId: param('projectId'),
            }
          : { agentSlug: param('agentSlug') ?? 'ask-ai', fullAgentList: true }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] listConversations error:', error);
      // An unknown ?projectId= is a 404 from claw-auth, not an outage. Without
      // this it would read as "claw-auth is down" and the client would retry.
      throw new ContractError(clawStatusFor(error), { success: false, error: message });
    }
  });

  /**
   * GET /api/xyne-ai/v2/conversations/:convId/messages
   * Query param: agentSlug (optional, defaults to 'ask-ai')
   */
  getConversationMessages = controller(api.xyneAi.conversationMessages, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }

    const agentSlug = input.query.agentSlug || 'ask-ai';
    const scope = input.query.scope === 'conversation' ? 'conversation' : undefined;

    try {
      const result = await getClawConversationMessages(
        { headers: input.headers, userId },
        convId,
        agentSlug,
        scope
      );
      const data = Array.isArray((result as { data?: unknown }).data)
        ? ((result as { data: Array<Record<string, unknown>> }).data).map((message) =>
            Array.isArray(message['uiFlows'])
              ? {
                  ...message,
                  uiFlows: (message['uiFlows'] as unknown[]).map((flow) =>
                    attachXyneAiFlowToken(flow, userId),
                  ),
                }
              : message,
          )
        : (result as { data?: unknown }).data;

      return {
        ...result,
        ...(data !== undefined && { data }),
        ...(result.toolInvocations && { toolInvocations: result.toolInvocations }),
        ...(result.invocationsByMsgId && { invocationsByMsgId: result.invocationsByMsgId }),
        ...(result.runByMsgId && { runByMsgId: result.runByMsgId }),
        ...(result.ratingByMsgId && { ratingByMsgId: result.ratingByMsgId }),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] getMessages error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  listConversationArtifacts = controller(api.xyneAi.conversationArtifacts, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }

    try {
      return await listClawConversationArtifacts({ headers: input.headers, userId }, convId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] listConversationArtifacts error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  getConversationArtifact = controller(api.xyneAi.artifact, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { id } = input.params;
    if (!id) {
      throw new ContractError(400, { success: false, error: 'id is required' });
    }

    try {
      return await getClawConversationArtifact({ headers: input.headers, userId }, id);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] getConversationArtifact error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  listArtifactComments = controller(api.xyneAi.artifactComments, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { id } = input.params;
    if (!id) {
      throw new ContractError(400, { success: false, error: 'id is required' });
    }
    try {
      return (await clawArtifactComments({ headers: input.headers, userId }, id)) as Record<string, unknown>;
    } catch (error) {
      logger.error('[XyneAIV2] listArtifactComments failed', error);
      throw new ContractError(500, { success: false, error: 'Failed to list comments' });
    }
  });

  addArtifactComment = controller(api.xyneAi.artifactCommentAdd, async (input, reply) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { id } = input.params;
    const { body, anchor } = input.body as { body?: string; anchor?: unknown };
    if (!id || !body?.trim()) {
      throw new ContractError(400, { success: false, error: 'id and body are required' });
    }
    try {
      const payload = { body, ...(anchor === undefined ? {} : { anchor }) };
      const result = (await addClawArtifactComment({ headers: input.headers, userId }, id, payload)) as Record<
        string,
        unknown
      >;
      reply.status(201);
      return result;
    } catch (error) {
      logger.error('[XyneAIV2] addArtifactComment failed', error);
      throw new ContractError(500, { success: false, error: 'Failed to add the comment' });
    }
  });

  resolveArtifactComment = controller(api.xyneAi.artifactCommentResolve, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { id, commentId } = input.params;
    if (!id || !commentId) {
      throw new ContractError(400, { success: false, error: 'id and commentId are required' });
    }
    try {
      const resolved = input.body?.resolved === true;
      return (await resolveClawArtifactComment(
        { headers: input.headers, userId },
        id,
        commentId,
        resolved
      )) as Record<string, unknown>;
    } catch (error) {
      logger.error('[XyneAIV2] resolveArtifactComment failed', error);
      throw new ContractError(500, { success: false, error: 'Failed to update the comment' });
    }
  });

  updateConversationArtifact = controller(api.xyneAi.artifactUpdate, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { id } = input.params;
    if (!id) {
      throw new ContractError(400, { success: false, error: 'id is required' });
    }

    const { title, pinned, status } = input.body;

    try {
      return await updateClawConversationArtifact({ headers: input.headers, userId }, id, {
        ...(typeof title === 'string' ? { title } : {}),
        ...(typeof pinned === 'boolean' ? { pinned } : {}),
        ...(typeof status === 'string' ? { status } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] updateConversationArtifact error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  /**
   * POST /api/xyne-ai/v2/messages/:messageId/rate — persist a 👍/👎 (+ optional
   * comment) for the AgentRun that produced an assistant message. Proxies to
   * claw-auth so the rating lands in agent_runs.rating (metrics SentimentPanel
   * + reload state). messageId is the assistant ChatMessage id.
   */
  rateRun = controller(api.xyneAi.rateMessage, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { messageId } = input.params;
    if (!messageId) {
      throw new ContractError(400, { success: false, error: 'messageId is required' });
    }

    const { rating, comment } = input.body;
    if (rating !== 'up' && rating !== 'down') {
      throw new ContractError(400, { success: false, error: "rating must be 'up' or 'down'" });
    }
    // Clamp the optional comment to 500 chars (matches the UI limit).
    const clampedComment = typeof comment === 'string' ? comment.slice(0, 500) : null;

    try {
      return await rateClawRun(
        { headers: input.headers, userId },
        messageId,
        rating,
        clampedComment
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] rateRun error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  /**
   * GET /api/xyne-ai/v2/conversations/:convId/live
   * SSE proxy to claw-auth's live stream so a Hubs AI tab that reloaded
   * mid-run can re-attach and stream the in-flight answer (snapshot + deltas)
   * instead of waiting for the run to finish. Verbatim frame passthrough.
   */
  streamConversationLive = controller(api.xyneAi.conversationLive, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }
    const agentSlug = (input.query.agentSlug as string) || 'ask-ai';
    const scope = input.query.scope;
    const clientHeaders = { cookie: input.headers.cookie, 'x-workspace-id': input.headers['x-workspace-id'] };

    return stream(async (res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('Content-Encoding', 'none');
      if (res.socket) res.socket.setNoDelay(true);
      res.flushHeaders();

      const pingInterval = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`: ping\n\n`);
          if (typeof (res as any).flush === 'function') (res as any).flush();
        }
      }, 20_000);

      const upstreamAbort = new AbortController();
      res.on('close', () => {
        clearInterval(pingInterval);
        if (!upstreamAbort.signal.aborted) upstreamAbort.abort();
      });

      try {
        await streamClawConversationLive({ headers: clientHeaders, userId }, res, convId, agentSlug, {
          signal: upstreamAbort.signal,
          ...(scope === 'conversation' ? { scope: 'conversation' as const } : {}),
        });
      } catch (error) {
        logger.error('[XyneAIv2] live proxy error:', error);
      } finally {
        clearInterval(pingInterval);
        if (!res.writableEnded) res.end();
      }
    });
  });

  /**
   * POST /api/xyne-ai/v2/conversations/:convId/notes
   * Body: { turns: [{ request, reply }], parentId? }. Saves turns Buddy answered on screen
   * into the chat history without a run. 409 while a reply is still running.
   */
  saveConversationNotes = controller(api.xyneAi.conversationNotes, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { convId } = input.params;
    if (!convId?.startsWith('chat-')) {
      throw new ContractError(400, { success: false, error: 'convId must be a direct chat' });
    }

    const parsed = ConversationNotesSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: 'turns must be request/reply pairs' });
    }

    const agentSlug = input.query.agentSlug || 'ask-ai';

    try {
      return await saveClawConversationNotes(
        { headers: input.headers, userId },
        convId,
        parsed.data.turns,
        agentSlug,
        parsed.data.parentId
      );
    } catch (error) {
      const status = error instanceof ClawNotesError && error.status < 500 ? error.status : 503;
      logger.error('[XyneAIv2] saveConversationNotes error:', error);
      throw new ContractError(status, { success: false, error: 'Failed to save notes' });
    }
  });

  /**
   * DELETE /api/xyne-ai/v2/conversations/:convId
   * Proxies to claw-auth to delete a conversation and all of its messages.
   */
  deleteConversation = controller(api.xyneAi.conversationDelete, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }

    const agentSlug = input.query.agentSlug || 'ask-ai';

    try {
      return await deleteClawConversation(
        { headers: input.headers, userId },
        convId,
        agentSlug
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] deleteConversation error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  /**
   * PATCH /api/xyne-ai/v2/conversations/:convId
   * Rename and/or pin a conversation. Ownership is enforced by claw-auth.
   */
  updateConversation = controller(api.xyneAi.conversationUpdate, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }

    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }

    const { title, pinned, projectId } = input.body;
    if (title === undefined && pinned === undefined && projectId === undefined) {
      throw new ContractError(400, { success: false, error: 'title, pinned or projectId is required' });
    }
    if (title !== undefined && (typeof title !== 'string' || !title.trim())) {
      throw new ContractError(400, { success: false, error: 'title must be a non-empty string' });
    }
    if (pinned !== undefined && typeof pinned !== 'boolean') {
      throw new ContractError(400, { success: false, error: 'pinned must be a boolean' });
    }
    // null unfiles the chat and is a meaningful value, so it is checked
    // separately from `undefined` (which means "leave membership alone").
    if (
      projectId !== undefined &&
      projectId !== null &&
      (typeof projectId !== 'string' || !projectId.trim())
    ) {
      throw new ContractError(400, { success: false, error: 'projectId must be a non-empty string or null' });
    }

    const agentSlug = input.query.agentSlug || 'ask-ai';

    try {
      return await patchClawConversation(
        { headers: input.headers, userId },
        convId,
        {
          ...(typeof title === 'string' ? { title } : {}),
          ...(typeof pinned === 'boolean' ? { pinned } : {}),
          ...(projectId === undefined ? {} : { projectId: projectId as string | null }),
        },
        agentSlug
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] updateConversation error:', error);
      // claw-auth 404s for a conversation that is not the caller's AND for a
      // project that is not theirs, without distinguishing them; forward its
      // status rather than matching on wording.
      const status =
        error instanceof ClawRequestError
          ? clawStatusFor(error)
          : message === 'Conversation not found'
            ? 404
            : 503;
      throw new ContractError(status, { success: false, error: message });
    }
  });

  publishDesignShare = controller(api.xyneAi.designSharePublish, { rateLimit: designSharesLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const parsed = designShareBodySchema.safeParse(input.body ?? {});
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: 'attachmentId and conversationId are required' });
    }
    try {
      return await publishClawDesignShare({ headers: input.headers, userId }, parsed.data);
    } catch (error) {
      throw this.projectFailure('publishDesignShare', error);
    }
  });

  getDesignShare = controller(api.xyneAi.designShare, { rateLimit: designSharesLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }
    try {
      return await getClawDesignShare({ headers: input.headers, userId }, convId);
    } catch (error) {
      throw this.projectFailure('getDesignShare', error);
    }
  });

  revokeDesignShare = controller(api.xyneAi.designShareRevoke, { rateLimit: designSharesLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { shareId } = input.params;
    if (!shareId) {
      throw new ContractError(400, { success: false, error: 'shareId is required' });
    }
    try {
      return await revokeClawDesignShare({ headers: input.headers, userId }, shareId);
    } catch (error) {
      throw this.projectFailure('revokeDesignShare', error);
    }
  });

  // --- Chat projects ------------------------------------------------------
  // Thin pass-through to claw-auth. Validation of names, lengths and sources
  // lives there (routes/chat-projects.ts); duplicating it here would only let
  // the two drift. What this layer owns is auth and status mapping.

  private projectFailure(label: string, error: unknown): ContractError {
    const message = error instanceof Error ? error.message : 'Internal server error';
    logger.error(`[XyneAIv2] ${label} error:`, error);
    return new ContractError(clawStatusFor(error), { success: false, error: message });
  }

  listChatProjects = controller(api.xyneAi.chatProjects, { rateLimit: chatProjectsLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    try {
      return await listClawChatProjects({ headers: input.headers, userId });
    } catch (error) {
      throw this.projectFailure('listChatProjects', error);
    }
  });

  createChatProject = controller(api.xyneAi.chatProjectCreate, { rateLimit: chatProjectsLimiter }, async (input, reply) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    try {
      const created = await createClawChatProject(
        { headers: input.headers, userId },
        (input.body ?? {}) as ClawChatProjectInput
      );
      reply.status(201);
      return created;
    } catch (error) {
      throw this.projectFailure('createChatProject', error);
    }
  });

  getChatProject = controller(api.xyneAi.chatProject, { rateLimit: chatProjectsLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { projectId } = input.params;
    if (!projectId) {
      throw new ContractError(400, { success: false, error: 'projectId is required' });
    }
    try {
      return await getClawChatProject({ headers: input.headers, userId }, projectId);
    } catch (error) {
      throw this.projectFailure('getChatProject', error);
    }
  });

  updateChatProject = controller(api.xyneAi.chatProjectUpdate, { rateLimit: chatProjectsLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { projectId } = input.params;
    if (!projectId) {
      throw new ContractError(400, { success: false, error: 'projectId is required' });
    }
    try {
      return await updateClawChatProject(
        { headers: input.headers, userId },
        projectId,
        (input.body ?? {}) as ClawChatProjectInput
      );
    } catch (error) {
      throw this.projectFailure('updateChatProject', error);
    }
  });

  deleteChatProject = controller(api.xyneAi.chatProjectDelete, { rateLimit: chatProjectsLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { projectId } = input.params;
    if (!projectId) {
      throw new ContractError(400, { success: false, error: 'projectId is required' });
    }
    try {
      return await deleteClawChatProject({ headers: input.headers, userId }, projectId);
    } catch (error) {
      throw this.projectFailure('deleteChatProject', error);
    }
  });

  reorderChatProjects = controller(api.xyneAi.chatProjectsReorder, { rateLimit: chatProjectsLimiter }, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { projectIds } = (input.body ?? {}) as { projectIds?: unknown };
    if (!Array.isArray(projectIds) || projectIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new ContractError(400, {
        success: false,
        error: 'projectIds must be an array of non-empty strings',
      });
    }
    try {
      return await reorderClawChatProjects({ headers: input.headers, userId }, projectIds as string[]);
    } catch (error) {
      throw this.projectFailure('reorderChatProjects', error);
    }
  });

  getConversationDebug = controller(api.xyneAi.conversationDebug, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { success: false, error: 'Authentication required' });
    }
    const { convId } = input.params;
    if (!convId) {
      throw new ContractError(400, { success: false, error: 'convId is required' });
    }
    // Run-page cursor. claw caps the page (default 25) and pages it with a
    // `before` runId; validated here rather than forwarded raw because both
    // values end up in a downstream URL. Anything malformed is dropped, which
    // just means "first page" — claw also warns about a cursor it ignored.
    const rawLimit = input.query.limit;
    const rawBefore = input.query.before;
    const paging = {
      ...(typeof rawLimit === 'string' && /^\d+$/.test(rawLimit) ? { limit: rawLimit } : {}),
      ...(typeof rawBefore === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(rawBefore)
        ? { before: rawBefore }
        : {}),
    };
    try {
      // `result` is forwarded untouched. The bundle carries `warnings`,
      // `totalRuns`, `truncated` and per-event trace payloads whose shape is
      // owned by xyne-claw's materializer; whitelisting fields here would blank
      // debugger panels the next time that format grows one.
      const result = await getClawDebugArtifacts(
        { headers: input.headers, userId },
        convId,
        input.query.agentSlug || 'ask-ai',
        paging
      );
      return result as unknown as { success: boolean; data: Record<string, unknown> };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      throw new ContractError(message === 'Debug artifacts not found' ? 404 : 503, {
        success: false,
        error: message,
      });
    }
  });

  /**
   * GET /api/xyne-ai/v2/attachments/:attachmentId/download
   */
  downloadAttachment = controller(api.xyneAi.attachmentDownload, async (input, reply) => {
    const { attachmentId } = input.params;
    const userId = input.user?.id;

    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    if (!attachmentId) {
      throw new ContractError(400, { error: 'attachmentId is required' });
    }

    try {
      const result = await downloadClawAttachment({ headers: input.headers, userId }, attachmentId);
      reply.header('Content-Type', result.contentType);
      reply.header('X-Content-Type-Options', 'nosniff');
      const policy =
        result.contentSecurityPolicy ??
        (SCRIPT_CAPABLE_TYPE.test(result.contentType) ? 'sandbox allow-same-origin' : null);
      if (policy) {
        reply.header('Content-Security-Policy', policy);
      }
      if (result.contentDisposition) {
        reply.header('Content-Disposition', result.contentDisposition);
      }
      if (result.contentLength) {
        reply.header('Content-Length', result.contentLength);
      }
      return file(result.buffer);
    } catch (error) {
      logger.error('Error in download attachment:', error);
      throw new ContractError(500, {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      });
    }
  });

  attachmentThumbnail = controller(api.xyneAi.attachmentThumbnail, async (input, reply) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    let thumbnail: Awaited<ReturnType<typeof fetchClawAttachmentThumbnail>>;
    try {
      thumbnail = await fetchClawAttachmentThumbnail({ headers: input.headers, userId }, input.params.attachmentId);
    } catch (error) {
      logger.error('Error in attachment thumbnail:', error);
      throw new ContractError(502, { success: false, error: 'Thumbnail unavailable' });
    }
    if (!thumbnail) {
      throw new ContractError(404, { success: false, error: 'No thumbnail' });
    }
    reply.header('Content-Type', thumbnail.contentType);
    reply.header('Cache-Control', 'private, max-age=86400');
    return file(thumbnail.buffer);
  });

  /**
   * GET /api/xyne-ai/agents
   * List all claw agents accessible to the current user.
   */
  listAccessibleAgents = controller(api.xyneAi.agents, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    try {
      return await listAccessibleClawAgents({
        headers: input.headers,
        userId,
        workspaceId: input.user?.workspaceId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] listAccessibleAgents error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  /**
   * GET /api/xyne-ai/agents/:slug/models
   * Models the agent's shared LiteLLM credential can serve, for the composer's
   * model picker. Agent-scoped by design: the list comes off that agent's own
   * key, so the picker can't offer a model the run would reject. Agents with no
   * litellm credential return `[]` and the picker hides.
   */
  listAgentModels = controller(api.xyneAi.agentModels, async (input) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }

    try {
      return await listClawAgentModels(
        { headers: input.headers, userId },
        input.params.slug
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      logger.error('[XyneAIv2] listAgentModels error:', error);
      throw new ContractError(503, { success: false, error: message });
    }
  });

  /** POST /api/xyne-ai/agents/:slug/warm: answers 202 at once; the warm-up runs after. */
  warmAgent = controller(api.xyneAi.agentWarm, async (input, reply) => {
    const userId = input.user?.id;
    if (!userId) {
      throw new ContractError(401, { error: 'Authentication required' });
    }
    void warmClawAgent({ headers: input.headers, userId }, input.params.slug || 'ask-ai').catch((error) =>
      logger.warn('[XyneAIv2] warmAgent failed:', error)
    );
    reply.status(202);
    return { success: true as const };
  });

  private handleError(res: Response, error: unknown, operation: string): void {
    logger.error(`Error in ${operation}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';

    if (!res.headersSent) {
      res.status(500).json({ success: false, error: errorMessage });
    } else {
      res.write(`data: ${JSON.stringify({ type: 'error', error: errorMessage })}\n\n`);
      if (!res.writableEnded) res.end();
    }
  }
}

export const xyneAIControllerV2 = new XyneAIControllerV2();
