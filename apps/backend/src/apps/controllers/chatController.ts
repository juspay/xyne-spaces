import type { UnreadableString } from '@xyne/spec';
import { z } from 'zod';
import { logger } from '@/utils/logger';
import { findOrCreateConversation, updateConversation, deleteConversationMessage, getChannelHistory, getConversationReplies } from '../core/conversationUtils';
import { repositories } from '@/database/repositories';
import { config } from '@/config/env';
import { resolveChannelId } from '../utils/channelUtils';
import { ChannelScopeType, MessageType } from '@xyne/shared';
import { deriveFactsFromPlaintext } from '@/services/encryption/facts';
import { api, appsChatPostMessageFields, refineAppsChatPostMessage, copyAtPath, derivedNames, makeUnreadable, parseRequestPath, requestContractOf, type RequestContract, type RouteBody, type DerivedFacts, type FieldFacts, type appsChatPostEphemeralResponseSchema, type appsChatDeleteMessageBodySchema, type appsChatAgentProgressBodySchema, type appsChatAgentProgressResponseSchema } from '@xyne/spec';
import { ContractError } from '@/framework/api';
import { deliverEphemeralMessage } from '../core/ephemeralDelivery';
import { checkBotMessageDelete } from '../core/botMessageDelete';
import { buildBotFlow, buildBotMarkdown, buildBotMessage, flowCheck, storedContentFacts } from '../core/botMessageContent';
import { openForSocket } from '@/services/websocketService';
import { ContentFormat, type ChatActionResponse } from '../types';
import { isAlphanumericId } from '@/utils/contentUtils';
import { redisService } from '@/services/redisService';

const ChatActionBodySchema = z.object({
  text: z.string().optional(), // plain text or Slack BlockKit — processed through parser
  markdownText: z.string().optional(), // raw markdown (with optional frontmatter) — stored as-is
  attachments: z.array(z.any()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(), // message metadata (e.g. hasAppActions, appId)
  // Only the internal S2S /api/internal/postAsUser route (no app auth) supplies this;
  // app-token callers are identified via req.user set by authenticateApp.
  userId: z.string().min(1, 'User ID is required').trim().optional(),
  uploadedFiles: z.array(z.object({
    originalName: z.string(),
    fileName: z.string(),
    fileSize: z.number(),
    mimeType: z.string(),
    fileUrl: z.string(),
    thumbnailUrl: z.string().optional(),
  })).optional(),
  contentFormat: z.nativeEnum(ContentFormat).optional(),
});

// The internal S2S postAsUser route's body: the bot route's (api.apps.chat.postMessage in
// @xyne/shared) plus the `userId` it posts as.
const PostMessageBodySchema = refineAppsChatPostMessage(
  z.object({ ...appsChatPostMessageFields, userId: ChatActionBodySchema.shape.userId }),
);
/** postMessage's encrypted fields and their facts (from the route contract's one body schema). */
const postMessageRequest = requestContractOf(api.apps.chat.postMessage) as RequestContract;

// The checked body. Plain or ciphertext: the typed route hands over its fields branded as
// ciphertext (RouteBody), the internal postAsUser route plain ones; both are strings here.

type AppsChatPostMessageBody = Omit<RouteBody<typeof api.apps.chat.postMessage>, 'visibleTo'> & { userId?: string };
type AppsChatUpdateMessageBody = RouteBody<typeof api.apps.chat.updateMessage>;
type AppsChatPostEphemeralBody = RouteBody<typeof api.apps.chat.postEphemeral>;
type AppsChatPostEphemeralResponse = z.output<typeof appsChatPostEphemeralResponseSchema>;
type AppsChatDeleteMessageBody = z.output<typeof appsChatDeleteMessageBodySchema>;
type AppsChatAgentProgressBody = z.output<typeof appsChatAgentProgressBodySchema>;
type AppsChatAgentProgressResponse = z.output<typeof appsChatAgentProgressResponseSchema>;

/** A card for one person goes only to someone of the workspace who can open its thread. */
async function assertSeesThread(userId: string, conversationId: string | undefined, channelId: string, workspaceId: string): Promise<void> {
  const [viewer, conversation] = await Promise.all([
    repositories.users.findById(userId),
    conversationId ? repositories.conversations.findById(conversationId) : null,
  ]);
  const channel = conversation ? await repositories.channels.findById(conversation.channelId) : null;
  if (viewer && channel?.id === channelId && viewer.workspaceId === workspaceId && channel.workspaceId === workspaceId) {
    const isDm = channel.scopeType === ChannelScopeType.DM || channel.scopeType === ChannelScopeType.GROUP_DM;
    if (channel.visibility === 'PUBLIC' && !isDm && viewer.role !== 'GUEST') return;
    if (await repositories.channelParticipants.isParticipant(channel.id, userId)) return;
  }
  throw new ContractError(403, { error: 'visibleTo cannot open this thread', code: 'FORBIDDEN' });
}

/**
 * postMessage's and updateMessage's error answers, as they have always been: ContractError
 * passes through, a "not found" message is a 404, a "required" one a 400, anything else a 500.
 */
function toChatContractError(error: unknown, logMessage: string): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(logMessage, error);
  if (error instanceof Error) {
    if (error.message.includes('not found')) {
      return new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
    }
    if (error.message.includes('required')) {
      return new ContractError(400, { error: error.message, code: 'VALIDATION_ERROR' });
    }
  }
  return new ContractError(500, { error: 'Internal server error' });
}

/** A history read's failure, with the answers the Express handlers gave. */
function historyError(error: unknown): ContractError {
  if (error instanceof Error) {
    if (error.message.includes('Invalid cursor format')) return new ContractError(400, { error: error.message, code: 'INVALID_CURSOR' });
    if (error.message.includes('not found')) return new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
  }
  return new ContractError(500, { error: 'Internal server error' });
}

export class ChatController {
  /**
   * All attachments of a conversation: GET /api/apps/chat/conversationAttachments
   * (api/apps/chat/chat.controller.ts; its contract opens the sealed file names).
   */
  conversationAttachments = async (conversationId: string) => {
    try {
      const attachments = await repositories.messageAttachments.findByConversationId(conversationId);
      return { conversationId, attachments };
    } catch (error) {
      logger.error('Error fetching conversation attachments:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * POST /api/internal/postAsUser (S2S, apps/backend/src/api/internal/s2s.controller.ts): posts
   * as the human user named by `userId` in the body (a USER message, not a BOT one). Throws
   * ContractError for every answer but the 201.
   *
   * Body: the bot route's (api.apps.chat.postMessage) plus `userId`; `appId` is passed on as sent.
   */
  postAsUser = async (sent: unknown): Promise<ChatActionResponse> => {
    const bodyResult = PostMessageBodySchema.safeParse(sent);
    if (!bodyResult.success) {
      throw new ContractError(400, {
        error: `Validation error`,
        code: 'VALIDATION_ERROR',
        details: bodyResult.error.issues
      });
    }
    try {
      // As the typed route's framework does: the encrypted fields keep their value as sent (the
      // parse wrapped them), their facts are derived from it, then they are made unreadable.
      const sentBody = sent as Record<string, unknown>;
      let checked = { ...(bodyResult.data as Record<string, unknown>) };
      for (const field of postMessageRequest.unreadableFields) {
        checked = copyAtPath(checked, sentBody, parseRequestPath(field) ?? [field]) as Record<string, unknown>;
      }
      const derived = deriveFactsFromPlaintext(checked, derivedNames(postMessageRequest));
      return await this.sendMessage({
        body: makeUnreadable(postMessageRequest, checked) as AppsChatPostMessageBody,
        markdownFacts: derived?.fields.markdownText,
        textFacts: derived?.fields.text,
        attachmentFacts: derived?.fields.attachments,
        flowFacts: derived?.fields.flow,
        // No bot: the human user's id from the body.
        senderUserId: bodyResult.data.userId,
        workspaceId: undefined,
        resolvedChannelId: undefined,
        appId: sentBody.appId,
        isPostAsUser: true,
      });
    } catch (error) {
      throw toChatContractError(error, 'Error posting message:');
    }
  };

  /**
   * Post a message to a channel or conversation: what POST /api/apps/chat/postMessage (and the
   * internal S2S postAsUser route) run once the body is checked. Throws ContractError for the
   * answers that are not the 201.
   *
   * The posting user is taken from the app token (req.user); only the internal
   * S2S postAsUser route passes userId in the body.
   *
   * Body: channelId or channelName or conversationId; text (plain text or Slack BlockKit) or
   * markdownText or flow (v2 Flow UI) or attachments; uploadedFiles; metadata.
   */
  sendMessage = async (input: {
    body: AppsChatPostMessageBody;
    senderUserId: string | undefined;
    workspaceId: string | undefined;
    /** A `channelId` that named a user, already turned into the bot's DM channel by validateChannelAccessForPostWithDm. */
    resolvedChannelId: string | undefined;
    appId: unknown;
    /** Facts the encryption service extracted from the encrypted `markdownText`. */
    markdownFacts?: FieldFacts;
    /** Facts the encryption service extracted from the encrypted `text` (Slack mentions, content facts). */
    textFacts?: FieldFacts;
    /** Facts of the sealed `attachments` (Slack ids, emoji shortcodes). */
    attachmentFacts?: FieldFacts;
    /** Facts of the sealed `flow` (flowErrors). */
    flowFacts?: FieldFacts;
    isPostAsUser: boolean;
    /** The one person who sees the card (postMessage's `visibleTo`): a flow in a thread. */
    visibleTo?: string;
  }): Promise<ChatActionResponse> => {
    try {
      const {
        channelId,
        channelName,
        text,
        markdownText,
        flow,
        conversationId,
        attachments,
        uploadedFiles,
        metadata,
        contentFormat,
      } = input.body;

      const senderUserId = input.senderUserId;
      if (!senderUserId) {
        throw new ContractError(400, { error: 'userId is required', code: 'VALIDATION_ERROR' });
      }

      // A `channelId` that names a user was turned into the bot's DM channel by
      // validateChannelAccessForPostWithDm; the internal S2S postAsUser route
      // skips that middleware and resolves here as before.
      const resolvedChannelId =
        input.resolvedChannelId ?? (await resolveChannelId(channelId, conversationId, channelName));

      // The workspace whose key the content is stored under: the bot's; the internal postAsUser
      // route has no bot, so its channel's.
      const workspaceId =
        input.workspaceId ?? (await repositories.channels.findById(resolvedChannelId))?.workspaceId ?? config.defaultWorkspaceId;

      if (input.visibleTo) await assertSeesThread(input.visibleTo, conversationId, resolvedChannelId, workspaceId);

      let content: string | UnreadableString;
      /** Facts of `content`, for the insert side effects (they never parse it). */
      let contentFacts: FieldFacts | undefined;
      let isMarkdown = !!markdownText || contentFormat === ContentFormat.MARKDOWN;

      if (flow) {
        const flowId = crypto.randomUUID();
        const appId = input.appId;
        if (appId !== undefined && !isAlphanumericId(appId)) {
          throw new ContractError(400, { error: 'Invalid appId', code: 'VALIDATION_ERROR' });
        }
        // The flow arrives sealed whole: checked by its facts, built into the content by compose
        // (screenId defaulting to flowId, the fallback text from data.fallbackText or the title).
        const flowErrors = flowCheck(input.flowFacts);
        if (flowErrors) {
          throw new ContractError(400, { error: 'Invalid flowJSON', code: 'VALIDATION_ERROR', details: flowErrors });
        }
        content = await buildBotFlow(
          flow,
          { appId: String(appId ?? ''), flowId, complete: true, idFromScreen: false, token: null, output: 'content' },
          workspaceId,
        );
        isMarkdown = false;
      } else if (markdownText) {
        content = await buildBotMarkdown(markdownText, input.markdownFacts, workspaceId);
        contentFacts = input.markdownFacts;
      } else if (contentFormat === ContentFormat.MARKDOWN) {
        content = text ? await buildBotMarkdown(text, input.textFacts, workspaceId) : '';
        contentFacts = input.textFacts;
      } else {
        // Built from Slack-format text: its facts are the built content's, as for a stored value.
        content = await buildBotMessage({ style: 'apps', text, attachments, textFacts: input.textFacts, partFacts: { attachments: input.attachmentFacts }, workspaceId });
        contentFacts = await storedContentFacts(content, workspaceId);
      }

      // The insert side effects read these facts as the message content's, as for
      // conversations.send (encrypted or not, they never parse the content). Never for a flow:
      // its content is the flow.
      const derived: DerivedFacts | undefined = contentFacts ? { version: 2, fields: { content: contentFacts } } : undefined;

      // Messages posted via the internal /api/internal/postAsUser route are authored
      // on behalf of a real human user (Digital Twin approvals), so they must be
      // persisted as USER messages — otherwise the dashboard renders them with the
      // Xyne bot avatar/name instead of the user's profile picture. Every other
      // (app-token) caller stays BOT. Gated on the trusted S2S route marker so an
      // app token can never forge a message that appears to come from a human.
      const messageType = input.isPostAsUser ? MessageType.USER : MessageType.BOT;

      return await findOrCreateConversation(
        resolvedChannelId,
        senderUserId,
        content,
        isMarkdown,
        conversationId,
        uploadedFiles,
        messageType,
        { ...(isMarkdown && { contentFormat: ContentFormat.MARKDOWN }), ...metadata },
        derived,
        input.visibleTo,
      );
    } catch (error) {
      throw toChatContractError(error, 'Error posting message:');
    }
  };

  /**
   * Post an ephemeral message — relayed to a single user over their user room and
   * never written to the messages table. What POST /api/apps/chat/postEphemeral (typed route,
   * apps/routes/chat.ts) runs once the body is checked; throws ContractError for the answers
   * that are not the 201.
   *
   * Same body as postMessage plus:
   * - user: string            — recipient's Xyne user id
   * - messageDelivery: string — EPHEMERAL (default) renders a card; OPENSCREEN
   *                             opens the flow as a popup wherever the recipient is
   *
   * The message vanishes on reload. An interactive `flow` stays actionable for the
   * lifetime of its signed token (30 minutes) without anything being stored, because
   * the token — not a DB row — is what tells FlowController which app owns the card.
   *
   * Delivery is best-effort and is NOT guaranteed by the 201: nothing is persisted,
   * so a recipient with no live socket never receives it and there is nothing to
   * catch up on when they reconnect.
   *
   * The minting and relaying live in core/ephemeralDelivery so this and the Slack
   * adapter's chat.postEphemeral cannot drift apart on authorization.
   */
  sendEphemeral = async (input: {
    body: AppsChatPostEphemeralBody;
    sender: { id: string; name: string } | undefined;
    workspaceId: string | undefined;
    /** Verified token appId (authenticateApp): safe to sign into the flow's capability. */
    appId: string | undefined;
    /** Facts the encryption service extracted from the encrypted `markdownText` (emoji shortcodes). */
    markdownFacts?: FieldFacts;
    /** Facts the encryption service extracted from the encrypted `text` (Slack mentions). */
    textFacts?: FieldFacts;
    /** Facts of the sealed `attachments` (Slack ids, emoji shortcodes). */
    attachmentFacts?: FieldFacts;
    /** Facts of the sealed `flow` (flowErrors). */
    flowFacts?: FieldFacts;
  }): Promise<AppsChatPostEphemeralResponse> => {
    try {
      const {
        channelId, channelName, conversationId, user, messageDelivery,
        text, markdownText, flow, attachments, metadata, contentFormat,
      } = input.body;

      const sender = input.sender;
      if (!sender) {
        throw new ContractError(400, { error: 'userId is required', code: 'VALIDATION_ERROR' });
      }

      const targetUser = await repositories.users.findById(user);
      if (!targetUser) {
        throw new ContractError(404, { error: `User not found: ${user}`, code: 'NOT_FOUND' });
      }

      const resolvedChannelId = await resolveChannelId(channelId, conversationId, channelName);

      const appId = input.appId;
      if (flow && (typeof appId !== 'string' || !appId)) {
        throw new ContractError(400, { error: 'Invalid appId', code: 'VALIDATION_ERROR' });
      }

      let content: string | undefined;
      const isMarkdown = !!markdownText || contentFormat === ContentFormat.MARKDOWN;

      if (!flow) {
        // Through the ingress proxy the result is workspace-DEK ciphertext: delivery re-encrypts
        // it per recipient socket, and the browser decrypts it.
        const workspaceId = input.workspaceId ?? config.defaultWorkspaceId;
        // Never stored: opened only as it is sent to the recipient's sockets (openForSocket).
        if (markdownText) {
          content = openForSocket(await buildBotMarkdown(markdownText, input.markdownFacts, workspaceId));
        } else if (contentFormat === ContentFormat.MARKDOWN) {
          content = text ? openForSocket(await buildBotMarkdown(text, input.textFacts, workspaceId)) : '';
        } else {
          content = openForSocket(await buildBotMessage({ style: 'apps', text, attachments, textFacts: input.textFacts, partFacts: { attachments: input.attachmentFacts }, workspaceId }));
        }
      }

      const result = await deliverEphemeralMessage({
        channelId: resolvedChannelId,
        conversationId,
        recipientId: targetUser.id,
        senderId: sender.id,
        senderName: sender.name,
        messageDelivery,
        ...(flow && { appId: appId as string }),
        // Sealed whole: delivery checks it by its facts and has compose complete and build it.
        ...(flow && { flow, flowFacts: input.flowFacts, workspaceId: input.workspaceId ?? config.defaultWorkspaceId }),
        content,
        isMarkdown,
        metadata,
      });

      if (!result.ok) {
        if (result.reason === 'not_in_channel') {
          throw new ContractError(403, {
            error: 'Recipient is not a participant of this channel',
            code: 'USER_NOT_IN_CHANNEL',
          });
        }
        throw new ContractError(400, {
          error: result.reason === 'invalid_app' ? 'Invalid appId' : 'Invalid flowJSON',
          code: 'VALIDATION_ERROR',
          ...(result.details && { details: result.details }),
        });
      }

      return {
        messageId: result.messageId,
        channelId: resolvedChannelId,
        conversationId: conversationId ?? null,
        visibleTo: targetUser.id,
        messageDelivery,
        ephemeral: true,
        // Broadcast, not delivered: an offline recipient silently misses it.
        delivery: 'best-effort',
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error posting ephemeral message:', error);
      if (error instanceof Error && error.message.includes('not found')) {
        throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
      }
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * Update a message in a conversation: what POST /api/apps/chat/updateMessage runs once the
   * body is checked. Throws ContractError for the answers that are not the 200.
   */
  editMessage = async (input: {
    body: AppsChatUpdateMessageBody;
    workspaceId: string | undefined;
    appId: unknown;
    /** Facts the encryption service extracted from the encrypted `markdownText` (emoji shortcodes). */
    markdownFacts?: FieldFacts;
    /** Facts the encryption service extracted from the encrypted `text` (Slack mentions). */
    textFacts?: FieldFacts;
    /** Facts of the sealed `attachments` (Slack ids, emoji shortcodes). */
    attachmentFacts?: FieldFacts;
    /** Facts of the sealed `flowJSON` (flowErrors). */
    flowFacts?: FieldFacts;
  }): Promise<ChatActionResponse> => {
    try {
      const { messageId, text, markdownText, flowJSON, attachments } = input.body;

      let content: string | UnreadableString;

      if (flowJSON) {
        // Sealed whole: checked by its facts, built by compose (the card's id is its screenId).
        const flowErrors = flowCheck(input.flowFacts);
        if (flowErrors) {
          throw new ContractError(400, { error: 'Invalid flowJSON', code: 'VALIDATION_ERROR', details: flowErrors });
        }
        const appId = input.appId;
        if (appId !== undefined && !isAlphanumericId(appId)) {
          throw new ContractError(400, { error: 'Invalid appId', code: 'VALIDATION_ERROR' });
        }
        content = await buildBotFlow(
          flowJSON,
          { appId: String(appId ?? ''), flowId: crypto.randomUUID(), complete: true, idFromScreen: true, token: null, output: 'content' },
          input.workspaceId ?? config.defaultWorkspaceId,
        );
      } else if (markdownText) {
        content = await buildBotMarkdown(markdownText, input.markdownFacts, input.workspaceId ?? config.defaultWorkspaceId);
      } else {
        content = await buildBotMessage({ style: 'apps', text, attachments, textFacts: input.textFacts, partFacts: { attachments: input.attachmentFacts }, workspaceId: input.workspaceId ?? config.defaultWorkspaceId });
      }

      return await updateConversation(messageId, content);
    } catch (error) {
      throw toChatContractError(error, 'Error updating message:');
    }
  };

  /**
   * Delete an app-authored bot message: what POST /api/apps/chat/deleteMessage (typed route,
   * apps/routes/chat.ts) runs once the body is checked. Only the app's own BOT messages, in
   * the channel the body names. Throws ContractError for the answers that are not the 200.
   */
  removeMessage = async (input: {
    body: AppsChatDeleteMessageBody;
    /** The bot user of the app token (authenticateApp). */
    userId: string | undefined;
  }): Promise<ChatActionResponse> => {
    try {
      const { messageId, channelId, channelName } = input.body;
      const userId = input.userId;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
      }

      const resolvedChannelId = await resolveChannelId(channelId, undefined, channelName);
      // The same check as the Slack-compatible chat.delete (core/botMessageDelete).
      const check = await checkBotMessageDelete(messageId, resolvedChannelId, userId);
      if (!check.ok) {
        if (check.reason === 'not_own') {
          throw new ContractError(403, { error: 'You can only delete bot messages posted by this app', code: 'FORBIDDEN' });
        }
        throw new ContractError(404, { error: 'Message not found', code: 'NOT_FOUND' });
      }

      return await deleteConversationMessage(messageId, userId);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error deleting message:', error);
      if (error instanceof Error && error.message.includes('not found')) {
        throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
      }
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * Publish an ephemeral agent progress signal (no DB write): what POST
   * /api/apps/chat/agentProgress (typed route) runs once the body is checked.
   *
   * The agent's spacesAppUserId comes from the app token — it must be a channel participant
   * (the route's channel access check).
   * Delivery: Redis pub/sub on `session:{channelId}:messages` — same channel as typing indicator,
   * so the dashboard WebSocket already subscribes. msgType=SYSTEM so it does not persist.
   */
  publishAgentProgress = async (input: {
    body: AppsChatAgentProgressBody;
    /** The agent's spacesAppUserId, from the verified app token. */
    userId: string;
  }): Promise<AppsChatAgentProgressResponse> => {
    try {
      const { conversationId, channelId, agentSlug, agentName, toolLabel, status, triggeredByUserId, sessionId } = input.body;
      const userId = input.userId;

      // Resolve channelId if only conversationId was given — dashboard subscribes on channel.
      const resolvedChannelId = await resolveChannelId(channelId, conversationId);

      const stateKey = `agent_progress:conversation:${conversationId}`;
      const stateTtlSeconds = 10 * 60;
      // Session-scoped done marker. The terminal `done` and a late tool-label
      // `working` arrive as separate webhook requests and can race across the
      // multi-hop async chain (claw → claw-auth → spaces → redis), sometimes by
      // more than a few seconds. Keying the marker by sessionId (the run id) makes
      // suppression deterministic: a straggler `working` from the finished run is
      // always dropped, while a brand-new run (new sessionId) is never suppressed —
      // unlike a time-window guard, which both misfires on slow stragglers and
      // wrongly eats the early `working` of an immediate re-run.
      const doneSessionKey = sessionId ? `agent_progress_done_session:${sessionId}` : null;
      const doneSessionTtlSeconds = 120;

      if (status !== 'done' && doneSessionKey && (await redisService.get(doneSessionKey))) {
        return { success: true, suppressed: true };
      }

      // Tool-label updates from the runner don't carry all presentation metadata;
      // carry it forward from the existing hash field so the Stop button and display
      // name survive across the whole run (and after a thread reopen/rehydrate).
      let resolvedTriggeredBy = triggeredByUserId ?? null;
      let resolvedAgentName = agentName ?? null;
      if ((!resolvedTriggeredBy || !resolvedAgentName) && status !== 'done') {
        const existingRaw = await redisService.getHashField(stateKey, userId);
        if (existingRaw) {
          try {
            const existing = JSON.parse(existingRaw) as { triggeredByUserId?: string; agentName?: string };
            resolvedTriggeredBy = resolvedTriggeredBy ?? existing.triggeredByUserId ?? null;
            resolvedAgentName = resolvedAgentName ?? existing.agentName ?? null;
          } catch { /* ignore malformed */ }
        }
      }

      const now = new Date().toISOString();
      const payload = {
        conversationId,
        channelId: resolvedChannelId,
        agentSlug,
        agentName: resolvedAgentName ?? agentSlug ?? null,
        agentUserId: userId,
        sessionId: sessionId ?? null,
        toolLabel: toolLabel ?? null,
        status,
        triggeredByUserId: resolvedTriggeredBy,
        timestamp: now,
      };

      // Persist current state in a Redis hash so clients that open the thread mid-run
      // (or reload) can rehydrate. TTL = 10 min matches the client's stale backstop;
      // a single tool step may run for minutes without emitting new progress events,
      // so anything shorter would vanish the spinner even though the agent is still working.
      if (status === 'done') {
        if (doneSessionKey) await redisService.set(doneSessionKey, now, doneSessionTtlSeconds);
        await redisService.deleteHashField(stateKey, userId);
      } else {
        await redisService.setHashField(stateKey, userId, JSON.stringify(payload), stateTtlSeconds);
      }

      // Broadcast the live event to subscribed sockets.
      const event = {
        messageId: `agent_progress_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        conversationId,
        senderId: userId,
        senderName: resolvedAgentName ?? agentSlug ?? 'agent',
        content: JSON.stringify({ type: 'agent_progress', data: payload }),
        msgType: MessageType.SYSTEM as const,
        createdAt: new Date(),
      };
      await redisService.broadcastMessageToSession(resolvedChannelId, event);

      return { success: true };
    } catch (error) {
      logger.error('[agentProgress] publish error:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * Channel history with cursor-based pagination: GET /api/apps/chat/channelHistory (typed:
   * api/apps/chat/chat.controller.ts; the channel resolved and checked by botChannel).
   */
  channelHistory = async (input: { channelId: string; limit: number; cursor?: string }) => {
    try {
      return await getChannelHistory(input.channelId, input.limit, input.cursor);
    } catch (error) {
      logger.error('Error fetching channel history:', error);
      throw historyError(error);
    }
  };

  /**
   * Conversation replies with cursor-based pagination: GET /api/apps/chat/conversationReplies
   * (typed, as channelHistory).
   */
  conversationReplies = async (input: { channelId: string; conversationId: string; limit: number; cursor?: string }) => {
    try {
      return await getConversationReplies(input.channelId, input.conversationId, input.limit, input.cursor);
    } catch (error) {
      logger.error('Error fetching conversation replies:', error);
      throw historyError(error);
    }
  };
}
