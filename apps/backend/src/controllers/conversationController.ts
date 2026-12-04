import { Request, Response } from 'express';
import type { AuthenticatedUser } from '@/types/express';
import { api, isEncryptedField, UnreadableString, type RouteResponse } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import type { DerivedFacts, FieldFacts } from '@xyne/shared';
import { keepMentionsWithin } from '@/utils/mentionParser';
import {
  ConversationRepository,
  CreateConversationInput,
} from '../database/repositories/conversationRepository';
import { ChannelRepository } from '../database/repositories/channelRepository';
import { ChannelParticipantRepository } from '../database/repositories/channelParticipantRepository';
import { MessageRepository, CreateMessageInput } from '../database/repositories/messageRepository';
import {
  MessageAttachmentRepository,
  CreateMessageAttachmentInput,
} from '../database/repositories/messageAttachmentRepository';
import { ReactionRepository } from '../database/repositories/reactionRepository';
import { UserRepository } from '../database/repositories/users';
import { websocketService } from '../services/websocketService';
import { redisService } from '../services/redisService';
import { clearConversationAgentProgress, readAgentProgress, requestClawAgentCancel } from '../services/agentProgressService';
import { uploadFiles, UploadedFileResult } from '../services/fileUploadService';
import { uploadMultiple } from '../middleware/upload';
import { Message } from '@prisma/client';
import { MessageType, AttachmentEntityType, ChannelScopeType, ChannelRole, WorkspaceRole } from '@xyne/shared';
import { BotCommandParser, botProcessor, BotMessageMetadata } from '../services/bots';
import { getBotInfo, isRegisteredBot } from '../bots/core/bot-utils';
import { v4 as uuidv4 } from 'uuid';
import { SendMessageResponse, GetMessagesResponse } from '../api/types/MessageTypes';
import { config } from '../config/env';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { ChannelUserStatusRepository } from '@/database/repositories/channelUserStatusRepository';
import { messageMetadataService } from '@/services/messageMetadataService';
import { unreadService } from '../services/unreadService';
import {
  canRecommendThreadSummary,
  getOrGenerateThreadSummary,
  getCachedSummary,
  deleteCachedSummary,
  isThreadSummaryEnabledForChannel,
  consumeThreadRecommendation,
  hasPendingRecommendations,
} from '@/services/threadSummaryService';
import {
  getTwinReplyDraftById,
  deleteTwinReplyDraftById,
  type TwinReplyDraft,
} from '@/services/twinReplyDraftService';
import { MessagesSideEffectHandler } from '../zero/side-effects/tables/messages-handler';
import { vespaQueue } from '@/queues/vespaQueue';
import { messageSchema } from '@/vespa/src/types';
import { db } from '@/database/client';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { replaceTicketSuggestionWithCreated } from '../utils/ticketSuggestionMarkdownGenerator';
import {
  markPulseItemAsSent as rewritePulseItemAsSent,
  updatePulseMerchant as rewritePulseMerchant,
} from '../utils/markPulseItemAsSent';
import { userActivityTrackingService } from '@/services/userActivityTrackingService';
import { ConversationV3Repository } from '../database/repositories/conversationV3Repository';
import { RecentConversationsRepository } from '../database/repositories/recentConversationsRepository';
import { serializeConversationV3Row } from '../serializers/conversationV3Serializer';
import { serializeRecentChannelConversations } from '../serializers/recentConversationsSerializer';
import {
  serializeConversationMessageRow,
  type SerializedConversationMessageRow,
} from '../serializers/conversationMessageSerializer';
import { getCallTicketsCreatedFromSuggestionsTotal } from '@/services/otel/suggestionMetrics';
import { processMeetLinksFromChatMessage } from '@/services/meetLinkService';
import { handleUnreadCount } from '@/zero/utils/unreadCountUtlis';
import { unwrapForWrite } from '@/zero/unreadableTransaction';
import { ensureDmConversationAuthorParticipant } from '@/utils/dmConversationParticipants';
import { ConversationParticipantRepository } from '@/database/repositories/conversationParticipantRepository';
import {
  decodeThreadListCursor,
  encodeThreadListCursor,
  type ThreadListCursor,
} from '@/utils/threadListCursor';

// Local type definitions
interface UserInfo {
  id: string;
  name: string;
  email: string;
  picture?: string;
}

/** What `reply` needs: the checked request, without req/res. */
type ReplyInput = {
  conversationId: string;
  content: string | undefined;
  msgType: MessageType | undefined;
  visibleTo: string | null | undefined;
  showInChannel: boolean;
  files: Express.Multer.File[];
  thumbnails: Express.Multer.File[];
  fileMetadata: Array<{ fileIndex: number; hasThumbnail: boolean; thumbnailIndex?: number }> | undefined;
  user: AuthenticatedUser;
  derived: DerivedFacts | undefined;
};

/** An answer `reply` / `handleBotCommand` return instead of writing it: its status and JSON body. */
type ReplyOutcome = { status: number; body: Record<string, unknown> };

/**
 * What the conversation reads (thread list, message, agent progress and cancel, reply drafts)
 * take from the request, without req/res: shared by the Express routes (and the SDK dispatcher)
 * and the typed Claw routes (api/conversations/claw). They return the answer and throw a
 * ContractError for a refusal; `undefined` is an empty answer (204).
 */
export type ConversationRequest = {
  params: Record<string, string | undefined>;
  query: unknown;
  body: unknown;
  user: AuthenticatedUser | undefined;
};

// Zod schema for validating file metadata structure
const fileMetadataSchema = z.array(
  z.object({
    fileIndex: z.number(),
    hasThumbnail: z.boolean(),
    thumbnailIndex: z.number().optional(),
    width: z.number().optional(), // Width in pixels (for images/videos)
    height: z.number().optional(), // Height in pixels (for images/videos)
    duration: z.number().optional(), // Duration in seconds (for videos)
  })
);

/** The agent-cancel route's 400: no agent named (or no conversation or login). */
const AGENT_CANCEL_REQUIRED = { success: false, error: 'conversationId, agentSlug, and auth are required' };

export class ConversationController {
  private conversationRepository: ConversationRepository;
  private channelRepository: ChannelRepository;
  private channelParticipantRepository: ChannelParticipantRepository;
  private messageRepository: MessageRepository;
  private messageAttachmentRepository: MessageAttachmentRepository;
  private reactionRepository: ReactionRepository;
  private userRepository: UserRepository;
  private channelUserStatusRespository: ChannelUserStatusRepository;
  private conversationV3Repository: ConversationV3Repository;
  private conversationParticipantRepository: ConversationParticipantRepository;
  private recentConversationsRepository: RecentConversationsRepository;

  constructor() {
    this.conversationRepository = new ConversationRepository();
    this.channelRepository = new ChannelRepository();
    this.channelParticipantRepository = new ChannelParticipantRepository();
    this.messageRepository = new MessageRepository();
    this.messageAttachmentRepository = new MessageAttachmentRepository();
    this.reactionRepository = new ReactionRepository();
    this.userRepository = new UserRepository();
    this.channelUserStatusRespository = new ChannelUserStatusRepository();
    this.conversationV3Repository = new ConversationV3Repository();
    this.conversationParticipantRepository = new ConversationParticipantRepository();
    this.recentConversationsRepository = new RecentConversationsRepository();
  }

  /**
   * Get a stable, explicitly paginated list of threads for the authenticated user.
   * Existing thread contents remain live through Zero; this endpoint controls only list membership
   * and initial placement.
   * GET /api/conversations/threads
   */
  getUserThreads = controller(
    api.conversations.threads,
    { invalidRequest: () => new ContractError(400, { error: 'Invalid thread list pagination parameters' }) },
    async ({ query, user }) => this.userThreads({ params: {}, query, body: undefined, user }),
  );

  /** The caller's thread list page: GET /api/conversations/threads and its Claw twin. */
  userThreads = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.threads>> => {
    const queryResult = z
      .object({
        limit: z.coerce.number().int().min(1).max(50).default(10),
        cursor: z.string().min(1).max(2048).optional(),
        sort: z.enum(['sections', 'recent']).default('sections'),
      })
      .safeParse(input.query);

    if (!queryResult.success) {
      throw new ContractError(400, { error: 'Invalid thread list pagination parameters' });
    }

    let cursor: ThreadListCursor | null = null;
    if (queryResult.data.cursor) {
      try {
        cursor = decodeThreadListCursor(queryResult.data.cursor);
      } catch {
        throw new ContractError(400, { error: 'Invalid thread list cursor' });
      }
    }

    try {
      const page = await this.conversationParticipantRepository.findUserThreadsPage(
        queryResult.data.limit,
        cursor,
        queryResult.data.sort
      );

      return {
          threads: page.threads,
          nextCursor: page.nextCursor ? encodeThreadListCursor(page.nextCursor) : null,
          hasMore: page.hasMore,
        };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('Failed to fetch user threads', { userId: input.user!.id, error });
      throw new ContractError(500, { error: 'Failed to fetch user threads' });
    }
  };

  /**
   * Get a single message in a conversation with attachments and nudgeCounts.
   * Mirrors one-row response shape from ZQL conversationMessage query.
   * Used for mobile background prefetch of thread message data.
   * GET /api/conversations/:conversationId/message/:messageId
   */
  getConversationMessage = controller(api.conversations.message, async ({ params, user }) =>
    this.conversationMessage({ params, query: {}, body: undefined, user }),
  );

  /** One message of a conversation: GET /api/conversations/:conversationId/message/:messageId and its Claw twin. */
  conversationMessage = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.message>> => {
    try {
      const { conversationId, messageId } = input.params;
      const userId = input.user!.id;
      if (!conversationId) {
        throw new ContractError(400, { error: 'Conversation ID is required' });
      }
      if (!messageId) {
        throw new ContractError(400, { error: 'Message ID is required' });
      }
      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        throw new ContractError(404, { error: 'Conversation not found' });
      }
      const channel = await this.channelRepository.findById(conversation.channelId);
      // A missing channel must deny rather than fall through: the optional chain below
      // would read as "not PRIVATE" and skip the participant check altogether.
      if (!channel || channel.workspaceId !== input.user!.workspaceId) {
        throw new ContractError(404, { error: 'Conversation not found' });
      }
      if (channel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId
        );
        if (!isParticipant) {
          throw new ContractError(403, {
              error: 'Access denied - not a channel participant',
              code: 'NOT_CHANNEL_PARTICIPANT',
            });
        }
      }

      const message = await this.messageRepository.findById(messageId);
      if (!message || message.conversationId !== conversationId) {
        throw new ContractError(404, { error: 'Message not found for this conversation' });
      }
      if (message.visibleTo !== null && message.visibleTo !== userId) {
        throw new ContractError(404, { error: 'Message not found for this conversation' });
      }

      const [attachments, nudgeCounts] = await Promise.all([
        message.hasAttachment
          ? db.messageAttachment.findMany({
              where: {
                entityId: message.messageId,
                entityType: AttachmentEntityType.CHAT,
                isDeleted: false,
              },
              orderBy: { createdAt: 'asc' },
            })
          : Promise.resolve([]),
        db.surfaceNudgeCount.findMany({
          where: {
            messageId: message.messageId,
            OR: [{ userId }, { channelId: { not: null } }],
          },
        }),
      ]);

      const serialized: SerializedConversationMessageRow = serializeConversationMessageRow(
        message,
        attachments,
        nudgeCounts
      );

      return serialized;
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('Error fetching conversation message:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * Get a conversation by message ID with its initialMessageAttachments and initialMessageNudgeCounts.
   * Mirrors the ZQL channelConversationsPaginatedV3 query response format.
   * Used for mobile background prefetch of conversation data.
   * GET /api/conversations/by-message/:messageId
   */
  getConversationByMessageId = controller(api.conversations.byMessage, async ({ params, user }) =>
    this.conversationByMessageId({ params, query: {}, body: undefined, user }),
  );

  /** A conversation by one of its messages: GET /api/conversations/by-message/:messageId and its Claw twin. */
  conversationByMessageId = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.byMessage>> => {
    try {
      const { messageId } = input.params;

      if (!messageId) {
        throw new ContractError(400, { error: 'Message ID is required' });
      }

      const result = await this.conversationV3Repository.getConversationByMessageId(messageId);

      if (!result) {
        throw new ContractError(404, { error: 'Conversation not found for this message' });
      }

      const { conversation, attachments, nudgeCounts } = result;
      const serialized = serializeConversationV3Row(conversation, attachments, nudgeCounts);

      return serialized;
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('Error fetching conversation by message ID:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  getRecentVisitedConversations = controller(api.conversations.recentVisited, async ({ user }) =>
    this.recentVisitedConversations({ params: {}, query: {}, body: undefined, user }),
  );

  /** Recently visited channels' conversations: GET /api/conversations/recent-visited and its Claw twin. */
  recentVisitedConversations = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.recentVisited>> => {
    try {
      const userId = input.user!.id;
      const days = config.recentVisitedConversations.lookbackDays;
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const channels =
        await this.recentConversationsRepository.getRecentVisitedChannelConversations(
          userId,
          cutoff
        );

      return {
          days,
          channels: serializeRecentChannelConversations(channels),
        };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('Error fetching recent visited conversations:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  // Helper method to get user info
  private async getUserInfo(userId: string): Promise<UserInfo> {
    // Check if this is a registered bot
    if (isRegisteredBot(userId)) {
      const botInfo = getBotInfo(userId);
      if (botInfo) {
        return botInfo;
      }
    }

    try {
      const user = await this.userRepository.findById(userId);
      if (user) {
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          picture: user.picture || undefined,
        };
      }
    } catch (error) {
      logger.warn(`Failed to lookup user ${userId}:`, error);
    }

    return {
      id: userId,
      name: 'User',
      email: 'user@example.com',
      picture: undefined,
    };
  }

  private async pushVespaJobForMessage(
    messageID: string,
    userId: string,
    workspaceId: string
  ): Promise<void> {
    vespaQueue
      .addJob({
        schema: messageSchema,
        jobType: 'feed',
        docId: messageID,
        userId: userId,
        ...(workspaceId ? { workspaceId } : {}),
      })
      .catch(async (error) => {
        logger.error('Error queuing Vespa job for channel:', error);
        try {
          const vespaLogs = db.vespaInsertionLogs;
          if (vespaLogs) {
            await vespaLogs.create({
              data: {
                status: 'FAILED',
                type: 'INSERT',
                entityId: messageID,
                entityType: messageSchema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId: userId,
                createdAt: new Date(),
                workspaceId: workspaceId,
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });
  }

  /**
   * POST /api/channels/{channelId}/conversations, for the SDK dispatcher (api/sdk/direct.ts).
   * The product route is typed: startConversation.
   */
  createConversation = async (req: Request, res: Response): Promise<void> => {
    const reqFiles =
      (req as Express.Request & { files?: { [fieldname: string]: Express.Multer.File[] } })
        .files || {};
    const answer = await this.createConversationAnswer({
      channelId: req.params.channelId,
      body: req.body,
      files: reqFiles['files'] || [],
      thumbnails: reqFiles['thumbnails'] || [],
      user: req.user,
    });
    res.status(answer.status).json(answer.body);
  };

  /** POST /api/channels/{channelId}/conversations - Create new conversation (start thread) with optional file attachments (multipart). */
  startConversation = controller(api.channels.createConversation, { upload: uploadMultiple }, async (input, reply) => {
    const uploaded = input.files ?? [];
    const answer = await this.createConversationAnswer({
      channelId: input.params.channelId,
      body: input.body,
      files: uploaded.filter((file) => file.fieldname === 'files'),
      thumbnails: uploaded.filter((file) => file.fieldname === 'thumbnails'),
      user: input.user,
    });
    if (answer.status >= 400) throw new ContractError(answer.status, answer.body as { error: string });
    reply.status(answer.status);
    return answer.body;
  });

  /** Starts a conversation: the status and body to answer (shared by the typed route and the SDK). */
  private async createConversationAnswer(input: {
    channelId: string;
    body: unknown;
    files: Express.Multer.File[];
    thumbnails: Express.Multer.File[];
    user: Request['user'];
  }): Promise<ReplyOutcome> {
    try {
      const { channelId, files, thumbnails } = input;
      const {
        content: rawContent,
        msgType,
        visibleTo,
        fileMetadata: fileMetadataJson,
      }: {
        content: string;
        msgType?: MessageType;
        visibleTo?: string | null;
        fileMetadata?: string;
      } = input.body as never;
      // Guests may only mention people in the channel (see keepMentionsWithin).
      const content =
        input.user?.role === WorkspaceRole.GUEST && rawContent?.includes('data-mention-type')
          ? keepMentionsWithin(
              rawContent,
              new Set(
                (await this.channelParticipantRepository.getChannelParticipants(channelId)).map(p => p.userId),
              ),
            )
          : rawContent;
      const userId = input.user!.id;

      // Parse file metadata if present
      let fileMetadata:
        | Array<{ fileIndex: number; hasThumbnail: boolean; thumbnailIndex?: number }>
        | undefined;
      if (fileMetadataJson) {
        try {
          const parsedMetadata = JSON.parse(fileMetadataJson);
          fileMetadata = fileMetadataSchema.parse(parsedMetadata);
          logger.info('Received valid file metadata', { metadata: fileMetadata });
        } catch (error) {
          logger.error('Failed to parse or validate fileMetadata', { error });
          return {
            status: 400,
            body: {
              error: 'Invalid file metadata format',
              details:
                error instanceof z.ZodError
                  ? error.issues
                  : 'File metadata must be a valid JSON array',
            },
          };
        }
      }

      logger.info('🎯 [CONVERSATION-API] Create conversation called:', {
        channelId,
        userId,
        contentLength: content?.length || 0,
        filesCount: files.length,
        thumbnailsCount: thumbnails.length,
        hasFileMetadata: !!fileMetadata,
        msgType,
      });
      // Validate required fields - either content or files must be present
      if ((!content || content.trim() === '') && files.length === 0) {
        return { status: 400, body: { error: 'Message content or files are required to start a conversation' } };
      }

      // Check if channel exists. The repository read is ACL-scoped, so a channel in
      // another workspace already resolves to null; the explicit comparison keeps the
      // boundary stated at the route rather than inherited from the layer below.
      const channel = await this.channelRepository.findById(channelId);
      if (!channel || channel.workspaceId !== input.user!.workspaceId) {
        return { status: 404, body: { error: 'Channel not found' } };
      }

      // 🔒 SECURITY FIX: PREVENT AUTO-ADD TO PRIVATE CHANNELS
      const isParticipant = await this.channelParticipantRepository.isParticipant(
        channelId,
        userId
      );
      if (!isParticipant) {
        // Only auto-add for PUBLIC channels
        if (channel.visibility === 'PUBLIC') {
          await this.channelParticipantRepository.addParticipant(channelId, userId, ChannelRole.MEMBER);
        } else {
          // PRIVATE channels require explicit invitation
          return {
            status: 403,
            body: {
              error: 'Access denied - you must be a member of this private channel to post messages',
              code: 'NOT_CHANNEL_MEMBER',
            },
          };
        }
      }

      // Upload files if any
      let uploadedFiles: UploadedFileResult[] = [];
      if (files.length > 0) {
        try {
          uploadedFiles = await uploadFiles(
            files,
            thumbnails.length > 0 ? thumbnails : undefined,
            fileMetadata
          );
        } catch (error) {
          logger.error('File upload failed:', error);
          // Send the actual error message to the client
          const errorMessage = error instanceof Error ? error.message : 'File upload failed';
          return { status: 400, body: { error: errorMessage } };
        }
      }

      // Check if this is a bot command (only for text content, not file uploads)
      if (content && content.trim() && BotCommandParser.isBotCommand(content.trim())) {
        // For bot commands in createConversation, we need to create the conversation first
        // then handle the bot command with the new conversationId

        // Create a placeholder conversation first
        const conversationData: CreateConversationInput = {
          channelId,
          createdBy: userId,
          initialMessageId: 'temp', // Will be updated after message creation
        };

        const conversation = await this.conversationRepository.create(conversationData);
        await ensureDmConversationAuthorParticipant({
          channelId,
          conversationId: conversation.conversationId,
          senderId: userId,
          scopeType: channel.scopeType as ChannelScopeType,
        });

        // Handle bot command with the new conversation ID
        return await this.handleBotCommand(content.trim(), conversation.conversationId, userId, {
          isNewConversation: true,
          channelId,
          initialMessageId: conversation.conversationId,
        });
      }

      // First create the message
      const messageData: CreateMessageInput = {
        conversationId: 'temp', // Will be updated after conversation creation
        senderId: userId,
        content: content?.trim() || '',
        msgType: msgType || MessageType.USER,
        hasAttachment: files.length > 0,
        visibleTo: visibleTo ?? null,
      };

      // Create a placeholder conversation first
      const conversationData: CreateConversationInput = {
        channelId,
        createdBy: userId,
        initialMessageId: 'temp', // Will be updated after message creation
      };

      const conversation = await this.conversationRepository.create(conversationData);

      // Update message with real conversation ID
      messageData.conversationId = conversation.conversationId;
      const message = await this.messageRepository.create(messageData);
      await ensureDmConversationAuthorParticipant({
        channelId,
        conversationId: conversation.conversationId,
        senderId: userId,
        scopeType: channel.scopeType as ChannelScopeType,
      });

      // Create attachment records if files were uploaded
      if (uploadedFiles.length > 0) {
        logger.info(
          `fixingAttachment Creating ${uploadedFiles.length} attachment records for message ${message.messageId}`
        );
        const attachmentData: CreateMessageAttachmentInput[] = uploadedFiles.map((file) => ({
          entityId: message.messageId,
          entityType: AttachmentEntityType.CHAT,
          channelId: channelId,
          originalFilename: file.originalName,
          size: file.fileSize,
          mimetype: file.mimeType,
          url: file.fileUrl,
          thumbnailUrl: file.thumbnailUrl ?? undefined,
          width: file.width,
          height: file.height,
          uploadedByUserId: userId,
          createdBy: userId,
          storageProvider: config.fileStorage.provider,
          conversationId: conversation.conversationId,
          workspaceId: input.user!.workspaceId!,
          metadata: file.metadata || {},
        }));

        await this.messageAttachmentRepository.createMany(attachmentData);
      }

      // Fetch created attachments from database
      const attachments =
        uploadedFiles.length > 0
          ? await this.messageAttachmentRepository.findByMessageId(message.messageId)
          : [];

      // Push Vespa job for message indexing
      this.pushVespaJobForMessage(message.messageId, userId, input.user!.workspaceId!).catch(
        (error) => {
          logger.error(
            `[ConversationController] Error pushing Vespa job for message ${message.messageId}:`,
            error
          );
        }
      );

      // Update conversation with real initial message ID
      await this.conversationRepository.update(conversation.conversationId, {
        initialMessageId: message.messageId,
      });
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);

      if (
        message.msgType === MessageType.USER &&
        input.user?.workspaceId &&
        channel.scopeType === ChannelScopeType.DEFAULT
      ) {
        void processMeetLinksFromChatMessage(
          message.content,
          input.user.workspaceId,
          conversation.conversationId,
          message.messageId,
        ).catch((error) => {
          logger.error('[ConversationController] Failed to process meet links from new conversation', {
            error: error instanceof Error ? error.message : 'Unknown error',
            conversationId: conversation.conversationId,
            messageId: message.messageId,
          });
        });
      }

      // Update channel last activity
      await this.channelRepository.updateLastActivity(channelId);

      // Reopen for all participants when a new conversation is started.
      await this.channelUserStatusRespository.reopenForAllParticipants(channelId);

      // Get sender info
      const senderInfo = await this.getUserInfo(message.senderId);

      // Broadcast new conversation via WebSocket
      const conversationMessage = {
        conversationId: conversation.conversationId,
        channelId,
        messageId: message.messageId,
        senderId: message.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: message.content,
        msgType: message.msgType,
        hasAttachment: message.hasAttachment,
        attachments: attachments,
        createdAt: message.createdAt,
      };

      logger.info('🚀 [CONVERSATION-CREATE] Broadcasting new_conversation event:', {
        conversationId: conversation.conversationId,
        channelId,
        messageId: message.messageId,
        senderName: senderInfo.name,
      });

      // Real-time broadcast via WebSocket (using session method for now)
      logger.info(
        '🔌 [WEBSOCKET-BROADCAST] Calling websocketService.broadcastToSession for channel:',
        channelId
      );
      await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);
      logger.info(
        '✅ [WEBSOCKET-BROADCAST] websocketService.broadcastToSession completed for channel:',
        channelId
      );

      logger.info(
        `fixingAttachment complete: conversation ${conversation.conversationId} with ${attachments.length} attachments`
      );
      // Also broadcast via Redis for horizontal scaling (using session method for now)
      logger.info(
        '📡 [REDIS-BROADCAST] Calling redisService.broadcastMessageToSession for channel:',
        channelId
      );
      await redisService.broadcastMessageToSession(channelId, conversationMessage);
      logger.info(
        '✅ [REDIS-BROADCAST] redisService.broadcastMessageToSession completed for channel:',
        channelId
      );

      await unreadService.markChannelAsViewed(channelId, userId, conversation.conversationId);

      // Update unread counts for participants so the badge number appears for recipients.
      const channelParticipants = await this.channelParticipantRepository.getChannelParticipants(channelId);
      await handleUnreadCount(
        channelId,
        true,
        channelParticipants.map(p => ({ userId: p.userId })),
        userId,
      );

      const handler = new MessagesSideEffectHandler({
        userID: userId,
        workspaceId: input.user!.workspaceId!,
        role: input.user!.role!,
        memberId: input.user!.memberId!,
        orgRole: input.user!.orgRole!,
      });
      handler
        .onInsert({
          entityId: message.messageId,
          entityType: 'messages',
          operation: 'insert',
        })
        .catch((err) => logger.error('Side-effect handler error: createConversation', err));

      userActivityTrackingService
        .trackMessageSent(userId, {
          messageId: message.messageId,
        })
        .catch((error) => {
          logger.error('[UserActivityTracking] Failed to track message sent activity:', {
            messageId: message.messageId,
            error: error,
          });
        });

      return {
        status: 201,
        body: {
        conversationId: conversation.conversationId,
        channelId: conversation.channelId,
        createdBy: conversation.createdBy,
        initialMessage: {
          messageId: message.messageId,
          content: message.content,
          msgType: message.msgType,
          hasAttachment: message.hasAttachment,
          edited: (message as Message & { edited?: boolean }).edited ?? false,
          attachments: attachments,
          createdAt: message.createdAt,
          sender: senderInfo,
        },
        replyCount: 0,
        pinned: conversation.pinned,
        createdAt: conversation.createdAt,
        },
      };
    } catch (error) {
      logger.error('Error creating conversation:', error);
      return { status: 500, body: { error: 'Internal server error' } };
    }
  }

  // GET /api/channels/{channelId}/conversations - Get conversations in channel
  getChannelConversations = async (req: Request, res: Response): Promise<void> => {
    try {
      const { channelId } = req.params;
      const userId = req.user!.id;

      // Check if channel exists. The repository read is ACL-scoped, so a channel in
      // another workspace already resolves to null; the explicit comparison keeps the
      // boundary stated at the route rather than inherited from the layer below.
      const channel = await this.channelRepository.findById(channelId);
      if (!channel || channel.workspaceId !== req.user!.workspaceId) {
        res.status(404).json({ error: 'Channel not found' });
        return;
      }

      // 🔒 SECURITY FIX: ENFORCE PARTICIPANT CHECK
      const isParticipant = await this.channelParticipantRepository.isParticipant(
        channelId,
        userId
      );
      if (!isParticipant && channel.visibility === 'PRIVATE') {
        res.status(403).json({
          error: 'Access denied - not a channel participant',
          code: 'NOT_CHANNEL_PARTICIPANT',
        });
        return;
      }

      // Get user's last viewed conversation for this channel
      const participant = await this.channelUserStatusRespository.findParticipant(
        channelId,
        userId
      );
      const lastViewedConversationId = participant?.lastViewedConversationId || null;

      const conversations = await this.conversationRepository.getChannelConversations(channelId);

      // Collect all message IDs for bulk reaction loading
      const messageIds = conversations
        .map((conv) => conv.initialMessageId)
        .filter((id) => id !== null);

      // Load reactions for all initial messages in one call
      const reactionsData =
        messageIds.length > 0
          ? await this.reactionRepository.getMessagesReactions(messageIds, userId)
          : {};

      // Get initial message for each conversation
      const conversationsWithMessages = await Promise.all(
        conversations.map(async (conversation) => {
          try {
            const initialMessage = await this.messageRepository.findById(
              conversation.initialMessageId
            );
            const senderInfo = initialMessage
              ? await this.getUserInfo(initialMessage.senderId)
              : null;

            // Get attachments for initial message
            const attachments =
              initialMessage && initialMessage.hasAttachment
                ? await this.messageAttachmentRepository.findByMessageId(initialMessage.messageId)
                : [];

            // Get reactions for this message and map to frontend format
            const reactions = initialMessage
              ? (reactionsData[initialMessage.messageId] || []).map((r) => ({
                  emoji: r.emojiName,
                  count: r.count,
                  users: r.users,
                  reacted: r.userHasReacted,
                }))
              : [];

            return {
              conversationId: conversation.conversationId,
              channelId: conversation.channelId,
              createdBy: conversation.createdBy,
              replyCount: conversation.replyCount,
              pinned: conversation.pinned,
              lastActivityAt: conversation.lastActivityAt,
              createdAt: conversation.createdAt,
              initialMessage: initialMessage
                ? {
                    messageId: initialMessage.messageId,
                    content: initialMessage.content,
                    msgType: initialMessage.msgType,
                    hasAttachment: initialMessage.hasAttachment,
                    edited: (initialMessage as Message & { edited?: boolean }).edited ?? false,
                    attachments,
                    createdAt: initialMessage.createdAt,
                    sender: senderInfo,
                    reactions,
                  }
                : null,
            };
          } catch (error) {
            logger.error(
              `Error getting initial message for conversation ${conversation.conversationId}:`,
              error
            );
            return {
              conversationId: conversation.conversationId,
              channelId: conversation.channelId,
              createdBy: conversation.createdBy,
              replyCount: conversation.replyCount,
              pinned: conversation.pinned,
              lastActivityAt: conversation.lastActivityAt,
              createdAt: conversation.createdAt,
              initialMessage: null,
            };
          }
        })
      );

      res.status(200).json({
        channelId,
        conversations: conversationsWithMessages,
        total: conversationsWithMessages.length,
        lastViewedConversationId,
      });
    } catch (error) {
      logger.error('Error getting channel conversations:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // GET /api/conversations/{conversationId} - Get conversation details
  getConversationDetails = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId } = req.params;
      const userId = req.user!.id;

      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // 🔒 SECURITY FIX: ENFORCE PARTICIPANT CHECK
      const channel = await this.channelRepository.findById(conversation.channelId);
      if (channel && channel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId
        );
        if (!isParticipant) {
          res.status(403).json({
            error: 'Access denied - not a channel participant',
            code: 'NOT_CHANNEL_PARTICIPANT',
          });
          return;
        }
      }

      // Get all messages in conversation
      const messages = await this.messageRepository.getConversationMessages(conversationId, userId);

      // Get sender info and attachments for each message
      const messagesWithSenders = await Promise.all(
        (Array.isArray(messages) ? messages : messages.data || []).map(async (message) => {
          const attachments = message.hasAttachment
            ? await this.messageAttachmentRepository.findByMessageId(message.messageId)
            : [];

          return {
            messageId: message.messageId,
            conversationId: message.conversationId,
            senderId: message.senderId,
            content: message.content,
            msgType: message.msgType,
            hasAttachment: message.hasAttachment,
            edited: (message as Message & { edited?: boolean }).edited ?? false,
            attachments: attachments.map((att) => ({
              attachmentId: att.id,
              fileName: att.originalFilename,
              fileSize: att.size,
              mimeType: att.mimetype,
              fileUrl: att.url,
              thumbnailUrl: att.thumbnailUrl,
              uploadedBy: att.uploadedByUserId,
              messageId: att.entityId,
              conversationId: att.conversationId,
              createdAt: att.createdAt,
              metadata: att.metadata,
            })),
            createdAt: message.createdAt,
            sender: await this.getUserInfo(message.senderId),
          };
        })
      );

      res.status(200).json({
        conversationId: conversation.conversationId,
        channelId: conversation.channelId,
        createdBy: conversation.createdBy,
        replyCount: conversation.replyCount,
        pinned: conversation.pinned,
        lastActivityAt: conversation.lastActivityAt,
        createdAt: conversation.createdAt,
        messages: messagesWithSenders,
        messageCount: messagesWithSenders.length,
      });
    } catch (error) {
      logger.error('Error getting conversation details:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * POST /api/conversations/{conversationId}/messages: a reply in a thread, with optional files
   * (multipart `files`, and `thumbnails` for videos). `content` arrives as workspace-DEK
   * ciphertext (the encryption service transformed the client's) with its facts in `derived`, or
   * as plaintext where client encryption is off; it is stored as it is.
   */
  replyToConversation = controller(
    api.conversations.reply,
    {
      upload: uploadMultiple,
      // The message is stored under the caller's workspace DEK.
      encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
    },
    async ({ params, body, files, user, derived }, reply) => {
      if (!user) throw new ContractError(401, { error: 'Unauthorized' });
      const uploaded = files ?? [];

      // Parse file metadata if present
      let fileMetadata:
        | Array<{ fileIndex: number; hasThumbnail: boolean; thumbnailIndex?: number }>
        | undefined;
      if (body.fileMetadata) {
        try {
          const parsedMetadata = JSON.parse(body.fileMetadata);
          fileMetadata = fileMetadataSchema.parse(parsedMetadata);
          logger.info('Received valid file metadata', { metadata: fileMetadata });
        } catch (error) {
          logger.error('Failed to parse or validate fileMetadata', { error });
          throw new ContractError(400, {
            error: 'Invalid file metadata format',
            details: error instanceof z.ZodError ? error.issues : 'File metadata must be a valid JSON array',
          });
        }
      }

      let outcome: ReplyOutcome;
      try {
        outcome = await this.reply({
          conversationId: params.conversationId,
          content:
            body.content === undefined
              ? undefined
              : (unwrapForWrite('messages', { content: body.content }) as { content: string }).content,
          msgType: body.msgType,
          visibleTo: body.visibleTo,
          showInChannel: body.showInChannel === true,
          files: uploaded.filter((file) => file.fieldname === 'files'),
          thumbnails: uploaded.filter((file) => file.fieldname === 'thumbnails'),
          fileMetadata,
          user,
          derived: derived as DerivedFacts | undefined,
        });
      } catch (error) {
        logger.error('Error replying to conversation:', error);
        throw new ContractError(500, { error: 'Internal server error' });
      }
      if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
      reply.status(outcome.status);
      const answer = outcome.body as Omit<RouteResponse<typeof api.conversations.reply>, 'content'> & { content: string };
      // The stored content, opened only as the answer goes out (re-encrypted for the caller).
      return { ...answer, content: UnreadableString.make(answer.content) };
    },
  );

  /**
   * A reply in a thread, from the checked request: the dashboard's POST
   * /conversations/:conversationId/messages (replyToConversation) and the typed
   * POST /conversations/claw/:conversationId/messages. `content` is plaintext or workspace-DEK
   * ciphertext; for ciphertext, `derived` holds the facts the decisions below read. The answer is
   * returned, never written: refusals and errors as their status and body.
   */
  async reply(input: ReplyInput): Promise<ReplyOutcome> {
    const { conversationId, content, msgType, visibleTo, showInChannel, files, thumbnails, fileMetadata, user, derived } = input;
    const userId = user.id;
    if (files.length > 0) {
      logger.info('🎯 [CONVERSATION-API] Reply with files:', {
        conversationId,
        userId,
        filesCount: files.length,
        thumbnailsCount: thumbnails.length,
        hasFileMetadata: !!fileMetadata,
      });
    }

    // Validate required fields - either content or files must be present
    if ((!content || content.trim() === '') && files.length === 0) {
      return { status: 400, body: { error: 'Message content or files are required' } };
    }

    const conversation = await this.conversationRepository.findById(conversationId);
    if (!conversation) {
      return { status: 404, body: { error: 'Conversation not found' } };
    }

    // 🔒 SECURITY FIX: PREVENT AUTO-ADD TO PRIVATE CHANNELS
    // Fetch channel once for reuse throughout function
    const channel = await this.channelRepository.findById(conversation.channelId);
    const isParticipant = await this.channelParticipantRepository.isParticipant(
      conversation.channelId,
      userId
    );
    if (!isParticipant) {
      // Only auto-add for PUBLIC channels
      if (channel && channel.visibility === 'PUBLIC') {
        await this.channelParticipantRepository.addParticipant(
          conversation.channelId,
          userId,
          ChannelRole.MEMBER
        );
      } else {
        // PRIVATE channels require explicit invitation
        return { status: 403, body: {
          error: 'Access denied - you must be a member of this private channel to reply',
          code: 'NOT_CHANNEL_MEMBER',
        } };
      }
    }

    // Upload files if any
    let uploadedFiles: UploadedFileResult[] = [];
    if (files.length > 0) {
      try {
        uploadedFiles = await uploadFiles(
          files,
          thumbnails.length > 0 ? thumbnails : undefined,
          fileMetadata
        );
      } catch (error) {
        logger.error('File upload failed:', error);
        // Send the actual error message to the client
        const errorMessage = error instanceof Error ? error.message : 'File upload failed';
        return { status: 400, body: { error: errorMessage } };
      }
    }

    // Check if this is a bot command (only for text content, not file uploads).
    // Content that arrived as workspace-DEK ciphertext is opaque here; the encryption
    // service's extracted command (`derived`) stands in for parsing it.
    // The reply route runs unencrypted today (contract `sourceToDerived: {}`), so no facts
    // arrive; once `content` is listed in its contract they appear under `fields.content`.
    const facts: FieldFacts | undefined = (derived?.fields as Record<string, FieldFacts> | undefined)?.content;
    // Encrypted content is stored only with the visible length the encryption service measured;
    // a rule whose extraction policy leaves out `text` cannot be accepted (policy lives in the
    // encryption service's database, so this is a configuration error, not a client one).
    if (content && isEncryptedField(content) && facts?.textLength === undefined) {
      return { status: 400, body: {
        error: 'Encrypted content arrived without its derived length',
        code: 'ENC_DERIVED_INVALID',
      } };
    }
    const isBotCommand = facts?.isBotCommand !== undefined
      ? facts.isBotCommand
      : Boolean(content && content.trim() && BotCommandParser.isBotCommand(content.trim()));
    if (isBotCommand) {
      const commandText = facts?.isBotCommand !== undefined
        ? facts.commandName
          ? `/${facts.commandName} ${facts.commandArgs ?? ''}`
          : '/'
        : undefined;
      return this.handleBotCommand(content ? content.trim() : '', conversationId, userId, { commandText });
    }

    // Generate child conversation ID if showInChannel is true
    const childConversationId = showInChannel ? uuidv4() : undefined;

    // Create message
    const messageData: CreateMessageInput = {
      conversationId,
      senderId: userId,
      content: content ? content.trim() : '',
      msgType: msgType || MessageType.USER,
      hasAttachment: files.length > 0,
      showInChannel: showInChannel,
      childConversationId: childConversationId,
      visibleTo: visibleTo ?? null,
      contentLength: facts?.textLength,
    };

    const message = await this.messageRepository.create(messageData);

    // Create attachment records if files were uploaded
    if (uploadedFiles.length > 0) {
      const attachmentData: CreateMessageAttachmentInput[] = uploadedFiles.map((file) => ({
        entityId: message.messageId,
        entityType: AttachmentEntityType.CHAT,
        channelId: conversation.channelId,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl ?? undefined,
        width: file.width,
        height: file.height,
        uploadedByUserId: userId,
        createdBy: userId,
        storageProvider: config.fileStorage.provider,
        conversationId: conversationId,
        workspaceId: user.workspaceId!,
        metadata: file.metadata || {},
      }));

      await this.messageAttachmentRepository.createMany(attachmentData);
    }

    // Fetch created attachments from database
    const attachments =
      uploadedFiles.length > 0
        ? await this.messageAttachmentRepository.findByMessageId(message.messageId)
        : [];

    // Push Vespa job for message indexing
    this.pushVespaJobForMessage(message.messageId, userId, user.workspaceId!).catch(
      (error) => {
        logger.error(
          `[ConversationController] Error pushing Vespa job for message ${message.messageId}:`,
          error
        );
      }
    );

    // Create child conversation if showInChannel is true (similar to mutator logic)
    if (showInChannel && childConversationId) {
      // Create a new conversation for this message in the channel
      await this.conversationRepository.create({
        conversationId: childConversationId,
        channelId: conversation.channelId,
        createdBy: userId,
        initialMessageId: message.messageId,
        parentMessageId: conversation.initialMessageId,
        pinned: false,
      });
      await messageMetadataService.syncInitialMessageMd(childConversationId);
      await messageMetadataService.syncParentMessageMd(childConversationId);

      logger.info(
        `📤 [SEND-TO-CHANNEL] Created child conversation ${childConversationId} for message ${message.messageId}`
      );
    }

    // Update conversation reply count and last activity
    await this.conversationRepository.incrementReplyCount(conversationId);

    if (
      message.msgType === MessageType.USER &&
      user.workspaceId &&
      channel?.scopeType === ChannelScopeType.DEFAULT
    ) {
      void processMeetLinksFromChatMessage(
        // Extracted Meet links stand in for encrypted content.
        facts?.meetLinks ? facts.meetLinks.join(' ') : message.content,
        user.workspaceId,
        conversationId,
        message.messageId,
      ).catch((error) => {
        logger.error('[ConversationController] Failed to process meet links from reply', {
          error: error instanceof Error ? error.message : 'Unknown error',
          conversationId,
          messageId: message.messageId,
        });
      });
    }

    // Update reply count for previous message's child conversation if it exists
    // This matches the mutator logic - get the most recent previous message (limit 1) and check if it has showInChannel
    const mostRecentPrevMsg = await this.messageRepository.getMostRecentPreviousMessage(
      conversationId,
      message.createdAt
    );

    // Check if it has showInChannel and childConversationId
    if (mostRecentPrevMsg?.showInChannel && mostRecentPrevMsg.childConversationId) {
      await this.conversationRepository.update(mostRecentPrevMsg.childConversationId, {
        replyCount: 1,
      });
    }

    // Get sender info
    const senderInfo = await this.getUserInfo(message.senderId);

    // Broadcast message via WebSocket
    const chatMessage = {
      messageId: message.messageId,
      conversationId: message.conversationId,
      channelId: conversation.channelId,
      senderId: message.senderId,
      senderName: senderInfo.name,
      senderPicture: senderInfo.picture,
      content: message.content,
      msgType: message.msgType,
      hasAttachment: message.hasAttachment,
      attachments: attachments,
      createdAt: message.createdAt,
    };

    // Real-time broadcast via WebSocket (using session method for now)
    await websocketService.broadcastToSession(conversationId, 'new_message', chatMessage);

    // Also broadcast via Redis for horizontal scaling (using session method for now)
    await redisService.broadcastMessageToSession(conversationId, chatMessage);

    const handler = new MessagesSideEffectHandler({
      userID: userId,
      workspaceId: user.workspaceId!,
      role: user.role!,
      memberId: user.memberId!,
      orgRole: user.orgRole!,
    });
    handler
      .onInsert({
        entityId: message.messageId,
        entityType: 'messages',
        operation: 'insert',
        ...(derived ? { derived } : {}),
      })
      .catch((err) => logger.error('Side-effect handler error: replyToConversation', err));

    const response: SendMessageResponse = {
      messageId: message.messageId,
      conversationId: message.conversationId,
      content: message.content,
      msgType: message.msgType,
      hasAttachment: message.hasAttachment,
      edited: (message as Message & { edited?: boolean }).edited ?? false,
      attachments: attachments.map((att) => ({
        attachmentId: att.id,
        fileName: att.originalFilename,
        fileSize: att.size,
        mimeType: att.mimetype,
        fileUrl: att.url,
        thumbnailUrl: att.thumbnailUrl,
        uploadedBy: att.uploadedByUserId,
        messageId: att.entityId,
        conversationId: att.conversationId,
        createdAt: att.createdAt,
        metadata: att.metadata,
      })),
      createdAt: message.createdAt,
      sender: senderInfo,
    };

    return { status: 201, body: response };
  }


  // PUT /api/conversations/{conversationId}/pin - Toggle conversation pin
  toggleConversationPin = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId } = req.params;
      const userId = req.user!.id;

      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // 🔒 SECURITY FIX: ENFORCE PIN/UNPIN AUTHORIZATION
      const participation = await this.channelParticipantRepository.findParticipant(
        conversation.channelId,
        userId
      );
      if (!participation) {
        res.status(403).json({
          error: 'Access denied - not a channel participant',
          code: 'NOT_CHANNEL_PARTICIPANT',
        });
        return;
      }

      // Only channel admins or conversation creator can pin/unpin
      if (participation.role !== 'ADMIN' && conversation.createdBy !== userId) {
        res.status(403).json({
          error: 'Access denied - only channel admins or conversation creator can pin/unpin',
          code: 'INSUFFICIENT_PERMISSIONS',
        });
        return;
      }

      const updatedConversation = await this.conversationRepository.togglePin(conversationId);

      res.status(200).json({
        conversationId: updatedConversation.conversationId,
        pinned: updatedConversation.pinned,
        message: updatedConversation.pinned ? 'Conversation pinned' : 'Conversation unpinned',
      });
    } catch (error) {
      logger.error('Error toggling conversation pin:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // GET /api/conversations/{conversationId}/messages - Get conversation messages with pagination
  getConversationMessages = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId } = req.params;
      const { page, limit, before } = req.query;
      const userId = req.user!.id;

      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // 🔒 SECURITY FIX: ENFORCE PARTICIPANT CHECK
      const channel = await this.channelRepository.findById(conversation.channelId);
      if (channel && channel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId
        );
        if (!isParticipant) {
          res.status(403).json({
            error: 'Access denied - not a channel participant',
            code: 'NOT_CHANNEL_PARTICIPANT',
          });
          return;
        }
      }

      // Parse pagination parameters
      const pageNum = page ? parseInt(page as string) : undefined;
      const pageSize = limit ? parseInt(limit as string) : 50;
      const beforeDate = before ? new Date(before as string) : undefined;

      // Get messages with pagination if specified
      const messagesResult = await this.messageRepository.getConversationMessages(
        conversationId,
        userId,
        pageNum && pageSize
          ? {
              page: pageNum,
              pageSize,
              before: beforeDate,
            }
          : undefined
      );

      const messagesData = Array.isArray(messagesResult) ? messagesResult : messagesResult.data;

      // Get sender info and attachments for each message
      const messagesWithSenders = await Promise.all(
        messagesData.map(async (message: Message) => {
          const attachments = message.hasAttachment
            ? await this.messageAttachmentRepository.findByMessageId(message.messageId)
            : [];

          return {
            messageId: message.messageId,
            conversationId: message.conversationId,
            senderId: message.senderId,
            content: message.content,
            msgType: message.msgType,
            hasAttachment: message.hasAttachment,
            edited: (message as Message & { edited?: boolean }).edited ?? false,
            attachments: attachments.map((att) => ({
              attachmentId: att.id,
              fileName: att.originalFilename,
              fileSize: att.size,
              mimeType: att.mimetype,
              fileUrl: att.url,
              thumbnailUrl: att.thumbnailUrl,
              uploadedBy: att.uploadedByUserId,
              messageId: att.entityId,
              conversationId: att.conversationId,
              createdAt: att.createdAt,
              metadata: att.metadata,
            })),
            createdAt: message.createdAt,
            sender: await this.getUserInfo(message.senderId),
          };
        })
      );

      const response: GetMessagesResponse = {
        messages: messagesWithSenders,
        pagination: Array.isArray(messagesResult) ? undefined : messagesResult.pagination,
        total: messagesWithSenders.length,
      };

      res.status(200).json(response);
    } catch (error) {
      logger.error('Error getting conversation messages:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  private async handleBotCommand(
    content: string,
    conversationId: string,
    userId: string,
    options?: {
      isNewConversation?: boolean;
      channelId?: string;
      initialMessageId?: string;
      /**
       * Command to parse when `content` is ciphertext (rebuilt from the encryption
       * service's extracted command); `content` is still what gets stored.
       */
      commandText?: string;
    }
  ): Promise<ReplyOutcome> {
    try {
      const commandText = options?.commandText ?? content;
      // Parse and validate bot command
      const parseResult = await BotCommandParser.parseAndValidate(commandText);

      if ('error' in parseResult) {
        // Get bot name for sender ID, fallback to bot-system
        const botName = BotCommandParser.extractBotName(commandText);
        const senderId = botName || 'bot-system';

        // Use FlowJson error if available, otherwise create simple error
        let errorContent: string;
        if (parseResult.errorFlowJson) {
          errorContent = parseResult.errorFlowJson;
        } else {
          const errorData = {
            error: parseResult.error,
            botName: botName || 'bot-system',
            messageType: 'error',
          };
          errorContent = JSON.stringify(errorData);
        }

        const errorMessage = await this.messageRepository.create({
          conversationId,
          senderId,
          content: errorContent,
          msgType: MessageType.BOT,
        });

        // Broadcast error message
        const senderInfo = await this.getUserInfo(userId);
        const chatMessage = {
          messageId: errorMessage.messageId,
          conversationId: errorMessage.conversationId,
          senderId: senderInfo.id,
          senderName: senderInfo.name,
          senderPicture: senderInfo.picture,
          content: errorContent, // Always stringified JSON
          msgType: errorMessage.msgType,
          createdAt: errorMessage.createdAt,
        };

        if (options?.isNewConversation && options.channelId) {
          // Update conversation with initial message ID
          await this.conversationRepository.update(conversationId, {
            initialMessageId: errorMessage.messageId,
          });
          await messageMetadataService.syncInitialMessageMd(conversationId);
          await this.channelRepository.updateLastActivity(options.channelId);

          // Broadcast as new conversation
          const conversationMessage = { ...chatMessage, channelId: options.channelId };
          await websocketService.broadcastToSession(
            options.channelId,
            'new_conversation',
            conversationMessage
          );
          await redisService.broadcastSessionEvent(options.channelId, {
            type: 'session_created',
            sessionId: conversationId,
            data: conversationMessage,
          });
        } else {
          // Broadcast as regular message
          await websocketService.broadcastToSession(conversationId, 'new_message', chatMessage);
          await redisService.broadcastMessageToSession(conversationId, chatMessage);
        }

        return {
          status: 400,
          body: {
            error: parseResult.error,
            messageId: errorMessage.messageId,
          },
        };
      }

      // Create trigger message with execution ID
      const executionId = uuidv4();

      // Extract large description from validated input if present
      let largeDescription: string | undefined;
      let simplifiedInput = parseResult.validatedInput;

      if (
        parseResult.validatedInput.description &&
        parseResult.validatedInput.description.length > 10000
      ) {
        logger.info(
          `🔍 [BOT-CMD] Large description detected (${parseResult.validatedInput.description.length} chars), extracting...`
        );
        largeDescription = parseResult.validatedInput.description;
        // Create simplified input without the large description for storage
        simplifiedInput = {
          ...parseResult.validatedInput,
          description: '[Large description - will be passed to bot]',
        };
      }

      const triggerMetadata: BotMessageMetadata = {
        botExecutionId: executionId,
        botName: parseResult.botName,
        messageType: 'trigger',
        data: simplifiedInput, // Use simplified input for metadata
      };

      // Create simplified command for storage (without huge description)
      let storedContent = content;
      if (largeDescription) {
        // Rebuild command without description parameter for storage
        const commandParts = content.split('--description');
        if (commandParts.length > 1) {
          // Remove description parameter from stored content
          storedContent = commandParts[0].trim();
          logger.info(
            `✂️ [BOT-CMD] Simplified stored content: ${storedContent.substring(0, 100)}...`
          );
        }
      }

      // Store simplified trigger message
      const triggerMessage = await this.messageRepository.createWithExecutionId(
        {
          conversationId,
          senderId: userId,
          content: storedContent, // Use simplified content
          msgType: MessageType.USER,
          metadata: triggerMetadata,
        },
        executionId
      );

      // Queue bot execution with full validated input (including large description)
      const queued = await botProcessor.queueBotExecution({
        executionId,
        conversationId,
        botName: parseResult.botName,
        input: parseResult.validatedInput, // Use original validated input with full description
        userId,
      });

      if (!queued) {
        throw new Error('Failed to queue bot execution');
      }

      // Broadcast trigger message
      const senderInfo = await this.getUserInfo(userId);
      const chatMessage = {
        messageId: triggerMessage.messageId,
        conversationId: triggerMessage.conversationId,
        senderId: senderInfo.id,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: triggerMessage.content,
        msgType: triggerMessage.msgType,
        createdAt: triggerMessage.createdAt,
      };

      if (options?.isNewConversation && options.channelId) {
        // Update conversation with initial message ID
        await this.conversationRepository.update(conversationId, {
          initialMessageId: triggerMessage.messageId,
        });
        await messageMetadataService.syncInitialMessageMd(conversationId);
        await this.channelRepository.updateLastActivity(options.channelId);

        // Broadcast as new conversation
        const conversationMessage = { ...chatMessage, channelId: options.channelId };
        await websocketService.broadcastToSession(
          options.channelId,
          'new_conversation',
          conversationMessage
        );
        await redisService.broadcastSessionEvent(options.channelId, {
          type: 'session_created',
          sessionId: conversationId,
          data: conversationMessage,
        });

        return { status: 201, body: {
          conversationId,
          channelId: options.channelId,
          messageId: triggerMessage.messageId,
          content: triggerMessage.content,
          msgType: triggerMessage.msgType,
          createdAt: triggerMessage.createdAt,
          sender: senderInfo,
          botExecution: {
            executionId,
            botName: parseResult.botName,
            queued: true,
          },
        } };
      } else {
        // Broadcast as regular message
        await websocketService.broadcastToSession(conversationId, 'new_message', chatMessage);
        await redisService.broadcastMessageToSession(conversationId, chatMessage);

        return { status: 201, body: {
          messageId: triggerMessage.messageId,
          conversationId: triggerMessage.conversationId,
          content: triggerMessage.content,
          msgType: triggerMessage.msgType,
          createdAt: triggerMessage.createdAt,
          sender: senderInfo,
          botExecution: {
            executionId,
            botName: parseResult.botName,
            queued: true,
          },
        } };
      }
    } catch (error) {
      logger.error('Error handling bot command:', error);
      return { status: 500, body: { error: 'Failed to process bot command' } };
    }
  }

  // PUT /api/conversations/{conversationId}/messages/{messageId} - Update a message
  updateMessage = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId, messageId } = req.params;
      const { content }: { content: string } = req.body;
      const userId = req.user!.id;

      logger.info('🔄 [MESSAGE-UPDATE] Update message called:', {
        conversationId,
        messageId,
        userId,
        contentLength: content?.length || 0,
      });

      // Validate required fields
      if (!content || content.trim() === '') {
        res.status(400).json({ error: 'Message content is required' });
        return;
      }

      // Check if conversation exists
      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Check if message exists
      const message = await this.messageRepository.findById(messageId);
      if (!message) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      // Verify message belongs to conversation
      if (message.conversationId !== conversationId) {
        res.status(400).json({ error: 'Message does not belong to this conversation' });
        return;
      }

      // Verify user is the sender (only sender can edit their own messages)
      if (message.senderId !== userId) {
        res.status(403).json({ error: 'You can only edit your own messages' });
        return;
      }

      // Don't allow editing bot messages
      if (message.msgType === MessageType.BOT) {
        res.status(403).json({ error: 'Bot messages cannot be edited' });
        return;
      }

      // Update message and set edited flag
      const updatedMessage = await this.messageRepository.update(messageId, {
        content: content.trim(),
        edited: true,
      });

      // Get sender info
      const senderInfo = await this.getUserInfo(updatedMessage.senderId);

      // Get attachments
      const attachments = updatedMessage.hasAttachment
        ? await this.messageAttachmentRepository.findByMessageId(updatedMessage.messageId)
        : [];

      // Broadcast message update via WebSocket
      const chatMessage = {
        messageId: updatedMessage.messageId,
        conversationId: updatedMessage.conversationId,
        channelId: conversation.channelId,
        senderId: updatedMessage.senderId,
        senderName: senderInfo.name,
        senderPicture: senderInfo.picture,
        content: updatedMessage.content,
        msgType: updatedMessage.msgType,
        hasAttachment: updatedMessage.hasAttachment,
        edited: (updatedMessage as Message & { edited?: boolean }).edited ?? false,
        attachments,
        createdAt: message.createdAt,
      };

      logger.info('🚀 [MESSAGE-UPDATE] Broadcasting message_updated event:', {
        conversationId,
        messageId,
        channelId: conversation.channelId,
      });

      // Real-time broadcast via WebSocket
      await websocketService.broadcastToSession(conversationId, 'message_updated', chatMessage);

      // Also broadcast via Redis for horizontal scaling
      await redisService.broadcastMessageToSession(conversationId, chatMessage);

      // Push Vespa job for message indexing
      this.pushVespaJobForMessage(message.messageId, userId, req.user!.workspaceId!).catch(
        (error) => {
          logger.error(
            `[ConversationController] Error pushing Vespa job for message ${message.messageId}:`,
            error
          );
        }
      );

      res.status(200).json({
        messageId: updatedMessage.messageId,
        conversationId: updatedMessage.conversationId,
        content: updatedMessage.content,
        msgType: updatedMessage.msgType,
        hasAttachment: updatedMessage.hasAttachment,
        edited: (updatedMessage as Message & { edited?: boolean }).edited ?? false,
        attachments,
        createdAt: updatedMessage.createdAt,
        sender: senderInfo,
      });
    } catch (error) {
      logger.error('Error updating message:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // PUT /api/conversations/{conversationId}/messages/{messageId}/ticket-suggestion
  // Update ticket suggestion block to ticket-created block
  updateTicketSuggestion = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId, messageId } = req.params;
      const { suggestionId, ticketId, xyneId, title, ticketConversationId } = req.body;
      const userId = req.user!.id;
      // Validate required fields
      if (!suggestionId || !ticketId || !xyneId || !title || !ticketConversationId) {
        res.status(400).json({
          error: 'suggestionId, ticketId, xyneId, title, and ticketConversationId are required',
        });
        return;
      }

      // Check if message exists
      const message = await this.messageRepository.findById(messageId);
      if (!message) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      // Verify message belongs to conversation
      if (message.conversationId !== conversationId) {
        res.status(400).json({ error: 'Message does not belong to this conversation' });
        return;
      }

      // Verify this is a bot message with ticket suggestions
      if (message.msgType !== MessageType.BOT) {
        res.status(400).json({ error: 'Only bot messages with ticket suggestions can be updated' });
        return;
      }

      const metadata = message.metadata as Record<string, any>;
      if (!metadata?.hasSuggestedTickets) {
        res.status(400).json({ error: 'Message does not contain ticket suggestions' });
        return;
      }

      // Get user info for createdBy field
      const userInfo = await this.getUserInfo(userId);

      // Replace ticket-suggestion block with ticket-created block (using suggestionId for identification)
      const updatedContent = replaceTicketSuggestionWithCreated(
        message.content,
        suggestionId, // Use UUID to find the suggestion
        {
          ticketId,
          xyneId,
          title,
          conversationId: ticketConversationId,
          createdBy: userInfo.email,
          createdAt: new Date().toISOString(),
        }
      );

      // Update message content and set edited flag
      const updatedMessage = await this.messageRepository.update(messageId, {
        content: updatedContent,
        edited: true,
      });

      getCallTicketsCreatedFromSuggestionsTotal().add(1, { workspaceId: req.user!.workspaceId! });

      // Get conversation for channelId
      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
      res.status(200).json({
        messageId: updatedMessage.messageId,
        conversationId: updatedMessage.conversationId,
        content: updatedMessage.content,
        edited: true,
      });
    } catch (error) {
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // PUT /api/conversations/{conversationId}/messages/{messageId}/pulse-item
  // Mark a Pulse actionable item as sent (moves it from pulseItems → pulseSent in frontmatter)
  markPulseItemAsSent = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId, messageId } = req.params;
      const { itemId } = req.body as { itemId: string };

      if (!itemId) {
        res.status(400).json({ error: 'itemId is required' });
        return;
      }

      const message = await this.messageRepository.findById(messageId);
      if (!message) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      if (message.conversationId !== conversationId) {
        res.status(400).json({ error: 'Message does not belong to this conversation' });
        return;
      }

      if (message.msgType !== MessageType.BOT) {
        res.status(400).json({ error: 'Only bot Pulse messages can be updated' });
        return;
      }

      const metadata = message.metadata as Record<string, unknown>;
      if (metadata?.['messageSubtype'] !== 'pulse_actionables') {
        res.status(400).json({ error: 'Message is not a Pulse actionables message' });
        return;
      }

      // Rewrite frontmatter to mark this item as sent
      const updatedContent = rewritePulseItemAsSent(
        message.content,
        itemId,
        new Date().toISOString()
      );

      const updatedMessage = await this.messageRepository.update(messageId, {
        content: updatedContent,
        edited: true,
      });

      res.status(200).json({
        messageId: updatedMessage.messageId,
        conversationId: updatedMessage.conversationId,
        content: updatedMessage.content,
        edited: true,
      });
    } catch (error) {
      logger.error('Error marking Pulse item as sent:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  // PUT /api/conversations/{conversationId}/messages/{messageId}/pulse-merchant
  // Update a merchant entry in a Pulse actionables message's YAML frontmatter
  updatePulseMerchant = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId, messageId } = req.params;
      const {
        merchantId: localMerchantId,
        orgId,
        orgName,
      } = req.body as {
        merchantId: string; // local frontmatter id, e.g. "m1"
        orgId: string;
        orgName: string;
      };

      if (!localMerchantId || !orgId || !orgName) {
        res.status(400).json({ error: 'merchantId, orgId, and orgName are required' });
        return;
      }

      const message = await this.messageRepository.findById(messageId);
      if (!message) {
        res.status(404).json({ error: 'Message not found' });
        return;
      }

      if (message.conversationId !== conversationId) {
        res.status(400).json({ error: 'Message does not belong to this conversation' });
        return;
      }

      if (message.msgType !== MessageType.BOT) {
        res.status(400).json({ error: 'Only bot Pulse messages can be updated' });
        return;
      }

      const metadata = message.metadata as Record<string, unknown>;
      if (metadata?.['messageSubtype'] !== 'pulse_actionables') {
        res.status(400).json({ error: 'Message is not a Pulse actionables message' });
        return;
      }

      // Resolve merchantId and productId from the Pulse org API
      const { pulseService } = await import('@/services/pulseService');
      const orgList = await pulseService.fetchOrgList();
      const matchedOrg = orgList.find((o) => (o.id ?? o.orgId) === orgId);

      const pulseMerchantIds = matchedOrg?.merchantIdList ?? matchedOrg?.merchantIds ?? [];
      const pulseMerchantId = pulseMerchantIds.length > 0 ? pulseMerchantIds[0] : null;

      // Fetch product/lead data for this org
      const products = await pulseService.fetchOrgLeadData(orgId);
      const productId =
        products.length > 0 ? (products[0].id ?? (products[0] as any).productId ?? null) : null;

      const updatedContent = rewritePulseMerchant(message.content, localMerchantId, {
        name: orgName,
        orgId,
        merchantId: pulseMerchantId,
        productId,
      });

      const updatedMessage = await this.messageRepository.update(messageId, {
        content: updatedContent,
        edited: true,
      });

      res.status(200).json({
        success: true,
        messageId: updatedMessage.messageId,
        conversationId: updatedMessage.conversationId,
      });
    } catch (error) {
      logger.error('Error updating Pulse merchant:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  /**
   * Clear every in-flight agent-progress signal for a conversation and broadcast
   * `done` to all subscribers, so the "agent working" pill / Stop button disappears
   * immediately and in sync across every open view of the thread.
   *
   * The Assistant spinner's `done` is otherwise only emitted when the orchestrator
   * stream finishes naturally (mutators.ts `broadcastBotProgress` finally block), so
   * a cancel must drive this itself — the upstream run can take seconds to unwind.
   * Keyed by agentUserId (the Redis hash field), reusing each stored payload so the
   * client computes the same key and drops the matching entry.
   */
  private clearConversationAgentProgress = async (conversationId: string): Promise<void> => {
    try {
      const conversation = await this.conversationRepository.findById(conversationId);
      const channelId = conversation?.channelId;
      if (!channelId) return;
      await clearConversationAgentProgress(conversationId, channelId);
    } catch (error) {
      logger.error('[clearConversationAgentProgress] failed:', error);
      throw error;
    }
  };

  /**
   * Cancel an in-flight agent run for the given conversation.
   * Proxies to xyne-claw-auth's cancel endpoint using conversationId lookup.
   * POST /api/conversations/:conversationId/agent-cancel
   */
  cancelAgentRun = controller(
    api.conversations.agentCancel,
    { invalidRequest: () => new ContractError(400, AGENT_CANCEL_REQUIRED) },
    async ({ params, body, user }) => this.cancelAgent({ params, query: {}, body, user }),
  );

  /** Cancels an agent run: POST /api/conversations/:conversationId/agent-cancel and its Claw twin. */
  cancelAgent = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.agentCancel>> => {
    try {
      const { conversationId } = input.params;
      const { agentSlug } = input.body as { agentSlug?: string };
      const userId = input.user?.id;

      if (!conversationId || !agentSlug || !userId) {
        throw new ContractError(400, { success: false, error: 'conversationId, agentSlug, and auth are required' });
      }

      const cancelRes = await requestClawAgentCancel({ conversationId, agentSlug, userId });

      if (!cancelRes.ok) {
        const body = (await cancelRes.json().catch(() => ({}))) as { error?: string };
        // Never forward a 401 from claw-auth to the client — apiClient.ts fires
        // clearAuthTokens + redirects to /auth on 401, which would log the user out.
        // 403 is safe to forward: the frontend interceptor only acts on 401, not 403.
        if (cancelRes.status === 401 || cancelRes.status === 403) {
          logger.warn('[cancelAgentRun] authorization failure from claw-auth', {
            originalStatus: cancelRes.status,
            conversationId,
            userId,
          });
        }
        const statusToSend = cancelRes.status === 401 ? 500 : cancelRes.status;
        throw new ContractError(statusToSend, { success: false, error: body.error ?? `Cancel failed: HTTP ${cancelRes.status}` });
      }

      // Clear the spinner only after cancel is confirmed — clears both channel and
      // thread views together. Doing this before would wipe the indicator even when
      // a non-owner's request is rejected upstream.
      try {
        await this.clearConversationAgentProgress(conversationId);
      } catch (cleanupError) {
        logger.error('[cancelAgentRun] progress cleanup failed after successful cancel:', cleanupError);
        throw new ContractError(500, { success: false, error: 'Cancel succeeded but progress state cleanup failed' });
      }

      // claw-auth's answer, passed through (a JSON object).
      return z.record(z.string(), z.unknown()).parse(await cancelRes.json());
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('[cancelAgentRun] error:', error);
      throw new ContractError(500, { success: false, error: 'Internal server error' });
    }
  };

  /**
   * Snapshot of in-flight agent-progress signals for this conversation.
   * Read-only view of the Redis hash written by xyne-claw-auth's agentProgress publisher.
   * Used by the dashboard when the thread panel opens so spinners re-hydrate after
   * leaving and re-entering the thread.
   * GET /api/conversations/:conversationId/agent-progress
   */
  getAgentProgress = controller(api.conversations.agentProgress, async ({ params, user }) =>
    this.agentProgress({ params, query: {}, body: undefined, user }),
  );

  /** The conversation's agent-progress snapshot: GET /api/conversations/:conversationId/agent-progress and its Claw twin. */
  agentProgress = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.agentProgress>> => {
    try {
      const { conversationId } = input.params;
      if (!conversationId) {
        throw new ContractError(400, { error: 'conversationId is required' });
      }
      const userId = input.user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      // Require the caller to have access to this conversation's channel before returning its
      // live agent-progress. Resolve conversation -> channel and require the same workspace +
      // membership as reading the conversation itself (PUBLIC channel = any workspace member,
      // PRIVATE = participant).
      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        throw new ContractError(404, { error: 'Conversation not found' });
      }
      const progressChannel = await this.channelRepository.findById(conversation.channelId);
      if (!progressChannel || progressChannel.workspaceId !== input.user?.workspaceId) {
        throw new ContractError(404, { error: 'Conversation not found' });
      }
      if (progressChannel.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(conversation.channelId, userId);
        if (!isParticipant) {
          throw new ContractError(403, { error: 'Access denied - not a channel participant' });
        }
      }

      const data = await readAgentProgress(conversationId);
      return { success: true, data };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('[agentProgress/get] error:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  getSummary = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId } = req.params;
      const userId = req.user!.id;
      if (!conversationId) {
        res.status(400).json({ error: 'Conversation ID is required' });
        return;
      }

      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      const channel = await this.channelRepository.findById(conversation.channelId);
      if (channel?.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId
        );
        if (!isParticipant) {
          res.status(403).json({
            error: 'Access denied - not a channel participant',
            code: 'NOT_CHANNEL_PARTICIPANT',
          });
          return;
        }
      }

      if (!isThreadSummaryEnabledForChannel(conversation.channelId)) {
        res.status(204).end();
        return;
      }

      const result = await getOrGenerateThreadSummary(conversationId, { enforceMinMessages: false });
      if (!result) {
        res.status(204).end();
        return;
      }

      res.status(200).json({ success: true, ...result });
    } catch (error) {
      logger.error('[getSummary] error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };

  getRecommendation = async (req: Request, res: Response): Promise<void> => {
    try {
      const { conversationId } = req.params;
      const userId = req.user!.id;
      if (!conversationId) {
        res.status(400).json({ error: 'Conversation ID is required' });
        return;
      }

      const conversation = await this.conversationRepository.findById(conversationId);
      if (!conversation || !isThreadSummaryEnabledForChannel(conversation.channelId)) {
        res.status(200).json({ success: true, recommended: false, enabled: false });
        return;
      }

      const channel = await this.channelRepository.findById(conversation.channelId);
      if (channel?.visibility === 'PRIVATE') {
        const isParticipant = await this.channelParticipantRepository.isParticipant(
          conversation.channelId,
          userId
        );
        if (!isParticipant) {
          res.status(403).json({
            error: 'Access denied - not a channel participant',
            code: 'NOT_CHANNEL_PARTICIPANT',
          });
          return;
        }
      }

      if (!(await canRecommendThreadSummary(conversationId))) {
        res.status(200).json({ success: true, recommended: false, enabled: true });
        return;
      }

      const recommended = await consumeThreadRecommendation(conversationId, userId);
      if (!recommended) {
        res.status(200).json({ success: true, recommended: false, enabled: true });
        return;
      }

      const cached = await getCachedSummary(conversationId);
      const summary = cached && { content: cached.content, cached: true, asOfMessageId: cached.asOfMessageId };
      res.status(200).json({ success: true, recommended: true, enabled: true, summary });

      if (!(await hasPendingRecommendations(conversationId))) {
        await deleteCachedSummary(conversationId);
      }
    } catch (error) {
      logger.error('[getRecommendation] error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };



  private forwardTwinDraftAction = async (
    draft: TwinReplyDraft,
    action: 'approve' | 'decline',
    actorUserId: string,
    editedMessage?: string,
  ): Promise<{ ok: boolean; status: number; error?: string; posted?: { channelId: string; conversationId?: string } }> => {
    const base = config.xyneClaw.authUrl.replace(/\/+$/, '');
    const url = `${base}/claw/api/v1/internal/twin-draft/action`;
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(config.internalS2sKey ? { 'x-s2s-key': config.internalS2sKey } : {}),
        },
        body: JSON.stringify({
          action,
          actorUserId,
          ...(editedMessage !== undefined ? { editedMessage } : {}),
          draft,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await resp.text().catch(() => '');
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: text.slice(0, 300) };
      }
      let posted: { channelId: string; conversationId?: string } | undefined;
      try {
        const parsed = JSON.parse(text) as { posted?: { channelId?: string; conversationId?: string } };
        if (parsed?.posted?.channelId) {
          posted = {
            channelId: parsed.posted.channelId,
            ...(parsed.posted.conversationId ? { conversationId: parsed.posted.conversationId } : {}),
          };
        }
      } catch {
      }
      return { ok: true, status: 200, ...(posted ? { posted } : {}) };
    } catch (err) {
      logger.error('[twin-draft-action] forward to claw-auth failed:', err);
      return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) };
    }
  };

  approveReplyDraft = controller(api.conversations.approveReplyDraft, async ({ params, body, user }) =>
    this.approveDraft({ params, query: {}, body, user }),
  );

  /** Approves a twin reply draft: POST /api/conversations/reply-drafts/:draftId/approve and its Claw twin. */
  approveDraft = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.approveReplyDraft>> => {
    try {
      const { draftId } = input.params;
      const userId = input.user!.id;
      if (!draftId) {
        throw new ContractError(400, { error: 'Draft ID is required' });
      }
      const draft = await getTwinReplyDraftById(draftId, userId);
      if (!draft) {
        throw new ContractError(404, { error: 'No draft to approve', code: 'NO_DRAFT' });
      }
      const editedRaw = (input.body as { editedMessage?: unknown } | undefined)?.editedMessage;
      const editedMessage = typeof editedRaw === 'string' ? editedRaw : undefined;

      const result = await this.forwardTwinDraftAction(draft, 'approve', userId, editedMessage);
      if (!result.ok) {
        throw new ContractError(502, { error: 'Failed to deliver reply', detail: result.error });
      }
      await deleteTwinReplyDraftById(draftId, userId);
      return { success: true, ...(result.posted ? { posted: result.posted } : {}) };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('[approveReplyDraft] error:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  declineReplyDraft = controller(api.conversations.declineReplyDraft, async ({ params, user }, reply) => {
    const declined = await this.declineDraft({ params, query: {}, body: undefined, user });
    if (declined) return declined;
    // Already gone: treat as success. A 204 is sent without a body.
    reply.status(204);
    return { success: true as const };
  });

  /** Declines a twin reply draft: POST /api/conversations/reply-drafts/:draftId/decline and its Claw twin. */
  declineDraft = async (input: ConversationRequest): Promise<RouteResponse<typeof api.conversations.claw.declineReplyDraft> | undefined> => {
    try {
      const { draftId } = input.params;
      const userId = input.user!.id;
      if (!draftId) {
        throw new ContractError(400, { error: 'Draft ID is required' });
      }
      const draft = await getTwinReplyDraftById(draftId, userId);
      if (!draft) {
        return undefined; // already gone — treat as success
      }
      await this.forwardTwinDraftAction(draft, 'decline', userId); // best-effort feedback
      await deleteTwinReplyDraftById(draftId, userId);
      return { success: true };
    } catch (error) {
      // A refusal decided above, answered as it is.
      if (error instanceof ContractError) throw error;
      logger.error('[declineReplyDraft] error:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
  };
}

/** The shared instance the typed routes (api/routes.ts) mount. */
export const conversationController = new ConversationController();
