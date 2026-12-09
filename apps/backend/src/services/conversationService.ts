import { sanitizeMessageContent } from '@/utils/contentUtils';
/**
 * Conversation Service
 * Extracted common logic for creating conversations and messages
 * Used by both ConversationController and external integrations
 */

import {
  ConversationRepository,
  CreateConversationInput,
} from '@/database/repositories/conversationRepository';
import { MessageRepository, CreateMessageInput } from '@/database/repositories/messageRepository';
import {
  MessageAttachmentRepository,
  CreateMessageAttachmentInput,
} from '@/database/repositories/messageAttachmentRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { keepMentionsWithin } from '@/utils/mentionParser';
import { ConversationParticipantRepository } from '@/database/repositories/conversationParticipantRepository';
import { UserRepository } from '@/database/repositories/users';
import { ConversationParticipation, MessageType, AttachmentEntityType, ChannelScopeType, ChannelRole, VespaInsertionStatus, VespaOperationType, WorkspaceRole, buildInitialMessageMd } from '@xyne/shared';
import { initialMessageMdTemplate, storedMessageContentTemplate, type ComposeInputs } from '@xyne/spec';
import { derive, UnreadableString } from '@xyne/spec';
import { uploadFiles, UploadedFileResult } from '@/services/fileUploadService';
import { openForSocket, websocketService } from './websocketService';
import { redisService } from './redisService';
import { isRegisteredBot, getBotInfo } from '@/bots/core/bot-utils';
import { config } from '@/config/env';
import { vespaQueue, vespaBackfillQueue } from '@/queues/vespaQueue';
import { messageSchema, fileSchema, SubApp, channelSchema } from '@/vespa/src/types';
import { db } from '@/database/client';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '@/utils/logger';
import { messageMetadataService } from '@/services/messageMetadataService';
import { replaceCustomEmojiShortcodesWithImg } from '@/utils/customEmojiUtils';
import { isSupportedMimeType } from '@/services/fileProcessor';
import { emitTicketCommented } from '@/automations/triggers/ticket-commented.trigger';
import { emitMessageReceived } from '@/automations/triggers/message-received.trigger';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';
import { buildUserQueryContext } from '@/utils/queryContext';
import { processMeetLinksFromChatMessage } from '@/services/meetLinkService';
import { channelsDeskTicketForConversation } from '@/bypassAcl/channelsDeskServices';
import type { DbConversation, DbMessage } from '@/database/db';
import { composeSafe } from '@/services/encryption/sealedBuilder';
import { readRowFacts } from '@/database/readFacts';
import { CustomEmojiRepository } from '@/database/repositories/customEmojiRepository';

/** `initial_message_md` composed from its fields (the content sealed). */
async function composeInitialMessageMd(inputs: ComposeInputs<typeof initialMessageMdTemplate>): Promise<UnreadableString> {
  const result = await composeSafe({ template: initialMessageMdTemplate, inputs }, { workspaceId: inputs.workspaceId ?? '' });
  if (result.unchanged) throw new Error('initial_message_md: compose returned unchanged without a current value');
  return result.value;
}

/** `initial_message_md` for a conversation that starts at the stored `message`, composed: its content is sealed. */
async function composeInitialMessageMdFor(message: DbMessage): Promise<UnreadableString> {
  const result = await composeSafe(
    {
      template: initialMessageMdTemplate,
      inputs: {
        messageId: message.messageId,
        conversationId: message.conversationId,
        workspaceId: message.workspaceId,
        senderId: message.senderId,
        content: message.content,
        msgType: message.msgType,
        createdAt: message.createdAt.getTime(),
        hasAttachment: message.hasAttachment,
        edited: message.edited,
        isDeleted: message.isDeleted,
        showInChannel: message.showInChannel,
        visibleTo: message.visibleTo,
        metadata: message.metadata,
        nudgeCount: message.nudgeCount,
        isSent: message.isSent,
        reactions_md: message.reactions_md,
        link_preview_md: message.link_preview_md,
        childConversationId: message.childConversationId,
      },
    },
    { workspaceId: message.workspaceId },
  );
  if (result.unchanged) throw new Error('initial_message_md: compose returned unchanged without a current value');
  return result.value;
}

interface UserInfo {
  id: string;
  name: string;
  email: string;
  picture?: string;
}

/**
 * Replace custom emoji shortcodes in message content.
 * Skips replacement for FlowJSON content to avoid corrupting the
 * data-flow-json HTML attribute with unescaped quote characters.
 * Emoji shortcodes inside FlowJSON text nodes are rendered by the
 * frontend's own text-node pipeline.
 */
async function replaceEmojisInContent(content: string): Promise<string> {
  if (content.includes('data-flow-json')) return content;
  return replaceCustomEmojiShortcodesWithImg(content);
}

export function extractMentionedUserIdsFromContent(content?: string | null): string[] {
  if (!content) return [];

  const regex = /<span\b[^>]*\bdata-user-id=["']([^"']+)["'][^>]*>/g;
  const userIds: string[] = [];

  for (const match of content.matchAll(regex)) {
    const userId = match[1];
    if (userId) userIds.push(userId);
  }
  logger.info('🔍 [MENTION-EXTRACT] Extracted user IDs:', userIds);

  return [...new Set(userIds)];
}

/**
 * A message's content as its column stores it (ciphertext with database encryption on), built by
 * the encryption service (an import's compose template), so the service never reads it: custom
 * emojis and the guest mention rule are already applied, the users it mentions come with it, and
 * the conversation's snapshots of it (initial_message_md, parent_message_md) are composed.
 */
export interface StoredMessageContent {
  content: string;
  mentionedUserIds: string[];
}

export interface CreateConversationWithMessageParams {
  channelId: string;
  userId: string;
  /** Plain text, or a sealed value (a delayed / draft / scheduled message's stored content). */
  content?: string | UnreadableString;
  msgType?: MessageType;
  files?: Express.Multer.File[];
  uploadedFiles?: UploadedFileResult[]; // For pre-uploaded files (external sources)
  metadata?: Record<string, unknown>;
  messageMetadata?: Record<string, unknown>;
  isBot?: boolean;
  createdAt?: Date;
  isAddingParticipant?: boolean;
  isMarkdown?: boolean;
  pinned?: boolean;
  /** Migration import: skip live-only side effects (MESSAGE_RECEIVED automations, meet-link extraction) so bulk-imported history never fires workflows. */
  suppressAutomations?: boolean;
  /** Caller replays MessagesSideEffectHandler.onInsert itself, which already emits MESSAGE_RECEIVED for the initial message — don't emit it twice. */
  emitsMessageReceivedViaSideEffects?: boolean;
  /** Slack migration import: with FILE_CONTENT_ENABLED=false, attachment Vespa feeds are downgraded to metadata-only. */
  isMigrationImport?: boolean;
  /** Content as stored, in place of `content` (see StoredMessageContent). */
  storedContent?: StoredMessageContent;
}

export interface AddMessageToConversationParams {
  conversationId: string;
  userId: string;
  /** Plain text, or a sealed value (a delayed / draft message's stored content). */
  content?: string | UnreadableString;
  msgType?: MessageType;
  files?: Express.Multer.File[];
  uploadedFiles?: UploadedFileResult[]; // For pre-uploaded files (external sources)
  metadata?: Record<string, unknown>;
  replyBroadcast?: boolean;
  lastActivityAt?: Date;
  isBot?: boolean;
  createdAt?: Date;
  isAddingParticipant?: boolean;
  isMarkdown?: boolean;
  /** Migration-only: advance participant read state to the imported reply timestamp. */
  markParticipantsRead?: boolean;
  /** Migration import: skip live-only side effects (TICKET_COMMENTED and MESSAGE_RECEIVED automations, meet-link extraction) so bulk-imported history never fires workflows. */
  suppressAutomations?: boolean;
  /** Caller replays MessagesSideEffectHandler.onInsert itself, which already emits MESSAGE_RECEIVED for the reply — don't emit it twice. */
  emitsMessageReceivedViaSideEffects?: boolean;
  /** Slack migration import: with FILE_CONTENT_ENABLED=false, attachment Vespa feeds are downgraded to metadata-only. */
  isMigrationImport?: boolean;
  /** Content as stored, in place of `content` (see StoredMessageContent). */
  storedContent?: StoredMessageContent;
}

export interface UpdateMessageParams {
  messageId: string;
  content?: string | UnreadableString;
  files?: Express.Multer.File[];
  uploadedFiles?: UploadedFileResult[]; // For pre-uploaded files (external sources)
  metadata?: Record<string, unknown>;
}

export class ConversationService {
  private conversationRepository: ConversationRepository;
  private conversationParticipantRepository: ConversationParticipantRepository;
  private messageRepository: MessageRepository;
  private messageAttachmentRepository: MessageAttachmentRepository;
  private channelRepository: ChannelRepository;
  private channelParticipantRepository: ChannelParticipantRepository;
  private userRepository: UserRepository;

  constructor() {
    this.conversationRepository = new ConversationRepository();
    this.conversationParticipantRepository = new ConversationParticipantRepository();
    this.messageRepository = new MessageRepository();
    this.messageAttachmentRepository = new MessageAttachmentRepository();
    this.channelRepository = new ChannelRepository();
    this.channelParticipantRepository = new ChannelParticipantRepository();
    this.userRepository = new UserRepository();
  }

  /**
   * Get user info - checks bot registry first, then user table
   * EXACT copy from conversationController.ts lines 34-65
   */
  async getUserInfo(userId: string): Promise<UserInfo> {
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

  /**
   * Pick which Vespa producer a job goes to based on the content's age.
   * Historical content (e.g. Slack migration writes original timestamps) is routed
   * to the backfill queues so a large import never floods/starves live ingestion.
   * Live messages always have createdAt≈now, so they never hit the backfill queues.
   * Threshold is VESPA_BACKFILL_AGE_DAYS (default 365 days).
   */
  private pickVespaQueue(createdAt?: Date) {
    const ageDays = config.vespa.backfillAgeDays;
    const thresholdMs = ageDays * 24 * 60 * 60 * 1000;
    const isHistorical = !!createdAt && createdAt.getTime() < Date.now() - thresholdMs;
    return isHistorical ? vespaBackfillQueue : vespaQueue;
  }

  private async pushVespaJobForMessage(messageID: string, userId: string, workspaceId?: string, createdAt?: Date): Promise<void> {
    this.pickVespaQueue(createdAt)
      .addJob({
        schema: messageSchema,
        jobType: 'feed',
        docId: messageID,
        ...(workspaceId ? { workspaceId } : {}),
      })
      .catch(async (error) => {
        logger.error('Error queuing Vespa job for channel:', error);
        // Log failed insertion to Postgres for later retry
        try {
          const vespaLogs = db.vespaInsertionLogs;
          if (vespaLogs) {
            const resolvedWorkspaceId = workspaceId
              ?? (await db.message.findUnique({ where: { messageId: messageID }, select: { workspaceId: true } }))?.workspaceId;
            if (!resolvedWorkspaceId) {
              logger.error(`[ConversationService] Cannot log Vespa insertion error: no workspaceId for message ${messageID}`);
              return;
            }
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
                workspaceId: resolvedWorkspaceId,
                createdAt: new Date(),
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });
  }

  private async pushVespaJobForChannel(
    channelId: string,
    userId: string,
    workspaceId?: string,
  ): Promise<void> {
    vespaQueue.addJob({
      schema: channelSchema,
      jobType: 'feed',
      docId: channelId,
      ...(workspaceId ? { workspaceId } : {}),
    }).catch(async (error) => {
      logger.error(`[ConversationService] Error queuing Vespa job for channel ${channelId}:`, error);
      // Log failed insertion to Postgres for later retry
      try {
        if (db.vespaInsertionLogs) {
          const resolvedWorkspaceId = workspaceId
            ?? (await db.channel.findUnique({ where: { id: channelId }, select: { workspaceId: true } }))?.workspaceId;
          if (!resolvedWorkspaceId) {
            logger.error(`[ConversationService] Cannot log Vespa insertion error: no workspaceId for channel ${channelId}`);
            return;
          }
          await db.vespaInsertionLogs.create({
            data: {
              status: VespaInsertionStatus.FAILED,
              type: VespaOperationType.INSERT,
              entityId: channelId,
              entityType: channelSchema,
              namespace: NAMESPACE,
              errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
              errorDetails: JSON.stringify(error),
              userId,
              workspaceId: resolvedWorkspaceId,
              createdAt: new Date(),
            },
          });
        }
      } catch (dbError) {
        logger.error('[ConversationService] Failed to log Vespa channel insertion error to database:', dbError);
      }
    });
  }

  private async pushVespaJobForAttachments(
    attachments: Array<{ id: string; mimetype: string }>,
    userId: string,
    workspaceId?: string,
    createdAt?: Date,
    // Slack migration import. With FILE_CONTENT_ENABLED=false such attachments get a
    // single metadata-only feed (nameOnly) instead of the full-content one: the worker
    // then skips the GCS download + parse (mapper) and never routes the file to the OCR
    // scheduler, so the file is searchable by name with none of the parse cost.
    isMigrationImport = false,
  ): Promise<void> {
    if (attachments.length === 0) return;

    // Filter only supported MIME types (PDF, DOCX, TXT, MD, etc.)
    const supportedAttachments = attachments.filter(att => isSupportedMimeType(att.mimetype));

    const metadataOnly = isMigrationImport && !config.fileContentFeed.enabled;
    if (metadataOnly) {
      logger.info(
        `[ConversationService] FILE_CONTENT_ENABLED=false — feeding ${supportedAttachments.length} migrated attachment(s) metadata-only (no content)`
      );
    }

    const queue = this.pickVespaQueue(createdAt);
    for (const attachment of supportedAttachments) {
      queue.addJob({
        schema: fileSchema,
        jobType: "feed",
        docId: attachment.id,
        app: SubApp.CHAT_ATTACHMENT,
        ...(workspaceId ? { workspaceId } : {}),
        ...(metadataOnly ? { nameOnly: true } : {}),
      }).catch(async (error) => {
        logger.error(`[ConversationService] Error queuing Vespa job for attachment ${attachment.id}:`, error);
        // Log failed insertion to Postgres
        try {
          if (db.vespaInsertionLogs) {
            const resolvedWorkspaceId = workspaceId
              ?? (await db.messageAttachment.findUnique({ where: { id: attachment.id }, select: { workspaceId: true } }))?.workspaceId;
            if (!resolvedWorkspaceId) {
              logger.error(`[ConversationService] Cannot log Vespa insertion error: no workspaceId for attachment ${attachment.id}`);
              return;
            }
            await db.vespaInsertionLogs.create({
              data: {
                status: "FAILED",
                type: "INSERT",
                entityId: attachment.id,
                entityType: fileSchema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId: userId,
                workspaceId: resolvedWorkspaceId,
                createdAt: new Date(),
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });
    }
  }

  /**
   * Create new conversation with initial message
   * EXACT extraction from conversationController.ts lines 82-179
   */
  /** Guests may only mention people in the channel (see keepMentionsWithin), on every path that saves a message. */
  private async guestSafeContent(senderRole: string | undefined, channelId: string, content: string): Promise<string> {
    if (senderRole !== WorkspaceRole.GUEST || !content.includes('data-mention-type')) return content;
    const participants = await this.channelParticipantRepository.getChannelParticipants(channelId);
    return keepMentionsWithin(content, new Set(participants.map((p) => p.userId)));
  }

  /**
   * What the plain path does to content before storing it (trim, custom emojis, guest mentions),
   * for sealed content: composed (storedMessageContent) from the `emojiShortcodes` facts, with the
   * mentions and meet links as facts. A guest's mention outside the channel cannot be stripped
   * from text the server cannot read, so the send is refused instead (as the Zero mutators do).
   */
  private async prepareSealedContent(
    content: UnreadableString,
    senderRole: string | undefined,
    channelId: string,
    workspaceId: string,
  ): Promise<{ content: UnreadableString; mentionedUserIds: string[]; meetLinks: string[] }> {
    const facts =
      (
        await readRowFacts(
          'Message',
          { content },
          {
            content: {
              spanMentionUserIds: derive.spanMentionUserIds,
              spanMentionGroupIds: derive.spanMentionGroupIds,
              userIds: derive.userIds,
              groupIds: derive.groupIds,
              handles: derive.handles,
              emojiShortcodes: derive.emojiShortcodes,
              meetLinks: derive.meetLinks,
            },
          },
          workspaceId,
        )
      ).content;

    if (senderRole === WorkspaceRole.GUEST && facts) {
      const userIds = [...new Set([...facts.userIds, ...facts.spanMentionUserIds])];
      if (facts.groupIds.length > 0 || facts.spanMentionGroupIds.length > 0 || facts.handles.length > 0) {
        throw new Error('Guests can only mention members of this channel');
      }
      if (userIds.length > 0) {
        const participants = await this.channelParticipantRepository.getChannelParticipants(channelId);
        const allowed = new Set(participants.map((p) => p.userId));
        if (userIds.some((id) => !allowed.has(id))) throw new Error('Guests can only mention members of this channel');
      }
    }

    const names = [...new Set(facts?.emojiShortcodes ?? [])];
    const emojis = names.length
      ? (await new CustomEmojiRepository().findManyByNames(names)).map((emoji) => ({ name: emoji.name, id: emoji.id }))
      : [];
    const stored = await composeSafe({ template: storedMessageContentTemplate, inputs: { content, emojis } }, { workspaceId });
    if (stored.unchanged) throw new Error('storedMessageContent: compose returned unchanged without a current value');
    return { content: stored.value, mentionedUserIds: facts?.spanMentionUserIds ?? [], meetLinks: facts?.meetLinks ?? [] };
  }

  async createConversationWithMessage(params: CreateConversationWithMessageParams) {
    const {
      channelId,
      userId,
      content,
      msgType,
      files = [],
      uploadedFiles = [],
      metadata,
      messageMetadata,
      isBot,
      isMarkdown,
      createdAt,
      isAddingParticipant = true,
      pinned,
      suppressAutomations = false,
      emitsMessageReceivedViaSideEffects = false,
      isMigrationImport = false,
      storedContent,
    } = params;

    // Check if channel exists
    const channel = await this.channelRepository.findById(channelId);
    if (!channel) {
      throw new Error('Channel not found');
    }

    // Check if user is channel participant (skip if isAddingParticipant is false)
    if (isAddingParticipant) {
      const isParticipant = await this.channelParticipantRepository.isParticipant(channelId, userId);
      if (!isParticipant && !isBot) {
        // Auto-add user as participant when they send first message
        await this.channelParticipantRepository.addParticipant(channelId, userId, ChannelRole.MEMBER);
        // Re-index channel in Vespa so permissions/memberCount reflect the new participant
        this.pushVespaJobForChannel(channelId, userId, channel?.workspaceId).catch((error) => {
          logger.error(`[ConversationService] Error pushing Vespa job for channel ${channelId} after adding participant:`, error);
        });
      }
    }

    // Handle file uploads - either from raw files or pre-uploaded files
    let processedFiles: UploadedFileResult[] = [];

    // Validate that we don't have both files and pre-uploaded files
    if (files.length > 0 && uploadedFiles.length > 0) {
      throw new Error('Cannot provide both files and uploadedFiles parameters');
    }

    if (files.length > 0) {
      // Upload new files
      try {
        let newFiles = await uploadFiles(files);
        processedFiles.push(...newFiles);
      } catch (error) {
        logger.error('File upload failed:', error);
        throw new Error('File upload failed');
      }
    } else if (uploadedFiles.length > 0) {
      // Use pre-uploaded files from external sources
      processedFiles.push(...uploadedFiles);
    }

    // Read once: the guest check and the author's participation below both need it.
    const sender = await this.userRepository.findById(userId);
    const sealed =
      !storedContent && content instanceof UnreadableString
        ? await this.prepareSealedContent(content, sender?.role, channelId, channel.workspaceId)
        : null;
    // An import's content is as stored (sealed already): written as it is, its mentions known.
    const messageContent: string | UnreadableString = storedContent
      ? UnreadableString.make(storedContent.content)
      : sealed?.content ??
      (await this.guestSafeContent(
        sender?.role,
        channelId,
        await replaceEmojisInContent(typeof content === 'string' ? content.trim() : ''),
      ));

    // Both ids are minted here so the conversation can carry a complete
    // initial_message_md on its INSERT. The alternative — insert a placeholder,
    // then patch initialMessageId, then patch the md — is three commits, and
    // between the first and the last the conversation is live with no message
    // body for every subscriber.
    const conversationId = uuidv4();
    const messageId = uuidv4();
    const resolvedMsgType = msgType || MessageType.USER;
    const messageCreatedAt = createdAt ?? new Date();
    const resolvedMessageMetadata = {
      ...messageMetadata,
      contentFormat: isMarkdown ? 'markdown' : 'html',
    };

    const messageData: CreateMessageInput = {
      messageId,
      conversationId,
      senderId: userId,
      // Sealed content goes to the repository as it is: the database layer stores the text it holds.
      content: messageContent,
      msgType: resolvedMsgType,
      hasAttachment: processedFiles.length > 0,
      metadata: resolvedMessageMetadata,
      createdAt: messageCreatedAt,
    };

    const conversationData: CreateConversationInput = {
      conversationId,
      channelId,
      createdBy: userId,
      initialMessageId: messageId,
      initial_message_md:
        typeof messageContent === 'string'
          ? buildInitialMessageMd({
              messageId,
              conversationId,
              workspaceId: channel.workspaceId,
              senderId: userId,
              content: (resolvedMessageMetadata as { contentFormat?: string } | null | undefined)?.contentFormat === 'markdown'
                ? sanitizeMessageContent(messageContent)
                : messageContent,
              msgType: resolvedMsgType,
              hasAttachment: processedFiles.length > 0,
              createdAt: messageCreatedAt.getTime(),
              metadata: resolvedMessageMetadata,
              // Mirror the messages column defaults the insert below relies on, so the
              // snapshot matches the row it describes.
              isSent: true,
              nudgeCount: 0,
            })
          : // Sealed content: the snapshot is composed from it (markdown sealed content is
            // stored as given: its sanitizing belongs to the caller's compose, e.g. markdownContent).
            await composeInitialMessageMd({
              messageId,
              conversationId,
              workspaceId: channel.workspaceId,
              senderId: userId,
              content: messageContent,
              msgType: resolvedMsgType,
              hasAttachment: processedFiles.length > 0,
              createdAt: messageCreatedAt.getTime(),
              metadata: resolvedMessageMetadata,
              isSent: true,
              nudgeCount: 0,
            }),
      metadata,
      pinned: pinned || false,
      ...(createdAt && { createdAt }),
    };

    const conversation = await this.conversationRepository.create(conversationData);
    const message = await this.messageRepository.create(messageData);

    if (sender) {
      await this.conversationParticipantRepository.createOrUpdateConversationParticipant(
        conversation.conversationId,
        userId,
        ConversationParticipation.MENTIONED,
        channelId
      );
    }

    const mentionedUserIds = storedContent
      ? storedContent.mentionedUserIds
      : typeof messageContent === 'string' ? extractMentionedUserIdsFromContent(messageContent) : (sealed?.mentionedUserIds ?? []);
    for (const userId of mentionedUserIds) {
      if (await this.userRepository.findById(userId)) {
        await this.conversationParticipantRepository.createOrUpdateConversationParticipant(
          conversation.conversationId,
          userId,
          ConversationParticipation.MENTIONED,
          channelId
        );
      }
    }

    // Create attachment records if files were uploaded
    if (processedFiles.length > 0) {
      // Fetch channel to get workspaceId for attachments
      const channel = await this.channelRepository.findById(channelId);
      if (!channel?.workspaceId) {
        throw new Error(`workspaceId required: channel ${channelId} not found for attachments`);
      }
      const attachmentData: CreateMessageAttachmentInput[] = processedFiles.map((file) => ({
        entityId: message.messageId,
        entityType: AttachmentEntityType.CHAT,
        channelId: channelId,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        ...(file.attachmentId && { id: file.attachmentId }),
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl,
        width: file.width,
        height: file.height,
        uploadedByUserId: userId,
        createdBy: userId,
        storageProvider: config.fileStorage.provider,
        conversationId: conversation.conversationId,
        workspaceId: channel.workspaceId,
        metadata: file.metadata || {},
        ...(createdAt && { createdAt }),
      }));
      await this.messageAttachmentRepository.createMany(attachmentData);

      // Fetch created attachments from database to get their real IDs for Vespa indexing
      // This ensures we have the correct DB entries ready before triggering ingestion
      const savedAttachments = await this.messageAttachmentRepository.findByMessageId(message.messageId);

      if (savedAttachments.length > 0) {
        const attachments = savedAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        this.pushVespaJobForAttachments(attachments, userId, channel?.workspaceId, message.createdAt, isMigrationImport).catch(error => {
          logger.error(`[ConversationService] Error pushing Vespa job for attachments in conversation ${conversation.conversationId}:`, error);
        });
      }
    }

    // Push Vespa job for message indexing
    this.pushVespaJobForMessage(message.messageId, userId, channel?.workspaceId, message.createdAt).catch((error) => {
      logger.error(
        `[ConversationService] Error pushing Vespa job for message ${message.messageId}:`,
        error
      );
    });

    if (
      !suppressAutomations &&
      !storedContent &&
      !isBot &&
      message.msgType === MessageType.USER &&
      channel.workspaceId &&
      channel.scopeType === ChannelScopeType.DEFAULT
    ) {
      void processMeetLinksFromChatMessage(
        // Sealed content: its meet links (facts) stand in for the text.
        typeof messageContent === 'string' ? messageContent : (sealed?.meetLinks ?? []).join(' '),
        channel.workspaceId,
        conversation.conversationId,
        message.messageId,
      ).catch(error => {
        logger.error('[ConversationService] Failed to process meet links from new chat conversation', {
          error: error instanceof Error ? error.message : 'Unknown error',
          conversationId: conversation.conversationId,
          messageId: message.messageId,
        });
      });
    }

    // Update channel last activity
    await this.channelRepository.updateLastActivity(channelId);

    // Get sender info
    const senderInfo = await this.getUserInfo(message.senderId);

    // Broadcast new conversation via WebSocket
    // const conversationMessage = {
    //   conversationId: conversation.conversationId,
    //   channelId,
    //   messageId: message.messageId,
    //   senderId: senderInfo.id,
    //   senderName: senderInfo.name,
    //   senderPicture: senderInfo.picture,
    //   content: message.content,
    //   msgType: message.msgType,
    //   hasAttachment: message.hasAttachment,
    //   attachments: processedFiles,
    //   createdAt: message.createdAt,
    // };

    // Real-time broadcast via WebSocket (using session method for now)
    // await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);

    // Also broadcast via Redis for horizontal scaling (using session method for now)
    // await redisService.broadcastMessageToSession(channelId, conversationMessage);

    // Fan out the automation `MESSAGE_RECEIVED` event for the first message in a
    // new channel conversation. Which message kinds fire is a user-configured
    // trigger condition; loops are prevented by the run chain. Fire-and-forget.
    // Migration import suppresses this so bulk-imported history never fires workflows.
    if (!suppressAutomations && !emitsMessageReceivedViaSideEffects) {
      void emitMessageReceived({
        messageId: message.messageId,
        conversationId: conversation.conversationId,
        channelId,
        msgType: message.msgType as MessageType,
        userId,
      });
      channelsDeskTicketForConversation(conversation.workspaceId, conversation.conversationId).catch(error => {
        logger.error('[ConversationService] Channels desk ticket failed:', { conversationId: conversation.conversationId, error });
      });
    }

    return {
      conversation,
      message,
      channel,
      senderInfo,
      uploadedFiles: processedFiles,
    };
  }

  /**
   * Add message to existing conversation
   * EXACT extraction from conversationController.ts lines 383-449
   */
  async addMessageToConversation(params: AddMessageToConversationParams) {
    const {
      conversationId,
      userId,
      content,
      msgType,
      files = [],
      uploadedFiles = [],
      metadata,
      replyBroadcast = false,
      lastActivityAt,
      isBot,
      isMarkdown,
      createdAt,
      isAddingParticipant = true,
      markParticipantsRead = false,
      suppressAutomations = false,
      emitsMessageReceivedViaSideEffects = false,
      isMigrationImport = false,
      storedContent,
    } = params;

    const conversation = await this.conversationRepository.findById(conversationId);
    if (!conversation) {
      throw new Error('Conversation not found');
    }
    const channel = await this.channelRepository.findById(conversation.channelId);

    // Check if user is channel participant (skip if isAddingParticipant is false)
    if (isAddingParticipant) {
      const isParticipant = await this.channelParticipantRepository.isParticipant(
        conversation.channelId,
        userId
      );
      if (!isParticipant && !isBot) {
        // Auto-add user as participant when they reply
        await this.channelParticipantRepository.addParticipant(
          conversation.channelId,
          userId,
          ChannelRole.MEMBER
        );
        // Re-index channel in Vespa so permissions/memberCount reflect the new participant
        this.pushVespaJobForChannel(conversation.channelId, userId).catch((error) => {
          logger.error(`[ConversationService] Error pushing Vespa job for channel ${conversation.channelId} after adding participant:`, error);
        });
      }
    }

    // Handle file uploads - either from raw files or pre-uploaded files
    let processedFiles: UploadedFileResult[] = [];

    // Validate that we don't have both files and pre-uploaded files
    if (files.length > 0 && uploadedFiles.length > 0) {
      throw new Error('Cannot provide both files and uploadedFiles parameters');
    }

    if (files.length > 0) {
      // Upload new files
      try {
        let newFiles = await uploadFiles(files);
        processedFiles.push(...newFiles);
      } catch (error) {
        logger.error('File upload failed:', error);
        throw new Error('File upload failed');
      }
    } else if (uploadedFiles.length > 0) {
      // Use pre-uploaded files from external sources
      processedFiles.push(...uploadedFiles);
    }

    // Read once: the guest check and the author's participation below both need it.
    const sender = await this.userRepository.findById(userId);
    const sealedWorkspaceId = channel?.workspaceId ?? conversation.workspaceId;
    const sealed =
      !storedContent && content instanceof UnreadableString
        ? await this.prepareSealedContent(content, sender?.role, conversation.channelId, sealedWorkspaceId)
        : null;
    // An import's content is as stored (sealed already): written as it is, its mentions known.
    const messageContent: string | UnreadableString = storedContent
      ? UnreadableString.make(storedContent.content)
      : sealed?.content ??
      (await this.guestSafeContent(
        sender?.role,
        conversation.channelId,
        await replaceEmojisInContent(typeof content === 'string' ? content.trim() : ''),
      ));

    // Create message
    // Generate child conversation ID if replyBroadcast is true
    const childConversationId = replyBroadcast ? uuidv4() : undefined;

    const messageData: CreateMessageInput = {
      conversationId,
      senderId: userId,
      // Sealed content goes to the repository as it is: the database layer stores the text it holds.
      content: messageContent,
      msgType: msgType || MessageType.USER,
      hasAttachment: processedFiles.length > 0,
      showInChannel: replyBroadcast,
      childConversationId: childConversationId,
      metadata: { ...metadata, ...(isMarkdown && { contentFormat: 'markdown' }) },
      ...(createdAt && { createdAt }),
    };

    const message = await this.messageRepository.create(messageData);
    if (sender) {
      await this.conversationParticipantRepository.createOrUpdateConversationParticipant(
        conversationId,
        userId,
        ConversationParticipation.AUTHOR,
        conversation.channelId
      );
    }

    const mentionedUserIds = storedContent
      ? storedContent.mentionedUserIds
      : typeof messageContent === 'string' ? extractMentionedUserIdsFromContent(messageContent) : (sealed?.mentionedUserIds ?? []);
    for (const userId of mentionedUserIds) {
      if (
        (await this.userRepository.findById(userId)) &&
        (await this.conversationParticipantRepository.findByConversationIdAndUserId(
          conversationId,
          userId
        )) != ConversationParticipation.AUTHOR
      ) {
        await this.conversationParticipantRepository.createOrUpdateConversationParticipant(
          conversationId,
          userId,
          ConversationParticipation.MENTIONED,
          conversation.channelId
        );
      }
    }

    // Create attachment records if files were uploaded
    if (processedFiles.length > 0) {
      if (!channel?.workspaceId) {
        throw new Error(`workspaceId required: channel ${conversation.channelId} not found for attachments`);
      }
      const attachmentData: CreateMessageAttachmentInput[] = processedFiles.map((file) => ({
        entityId: message.messageId,
        entityType: AttachmentEntityType.CHAT,
        channelId: conversation.channelId,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        ...(file.attachmentId && { id: file.attachmentId }),
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl,
        width: file.width,
        height: file.height,
        uploadedByUserId: userId,
        createdBy: userId,
        storageProvider: config.fileStorage.provider,
        conversationId: conversationId,
        workspaceId: channel.workspaceId,
        metadata: file.metadata || {},
        ...(createdAt && { createdAt }),
      }));

      await this.messageAttachmentRepository.createMany(attachmentData);

      // Fetch created attachments from database to get their real IDs for Vespa indexing
      const savedAttachments = await this.messageAttachmentRepository.findByMessageId(message.messageId);

      if (savedAttachments.length > 0) {
        const attachments = savedAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        this.pushVespaJobForAttachments(attachments, userId, channel?.workspaceId, message.createdAt, isMigrationImport).catch(error => {
          logger.error(`[ConversationService] Error pushing Vespa job for attachments in message ${message.messageId}:`, error);
        });
      }
    }

    // Push Vespa job for message indexing
    this.pushVespaJobForMessage(message.messageId, userId, channel?.workspaceId, message.createdAt).catch((error) => {
      logger.error(
        `[ConversationService] Error pushing Vespa job for message ${message.messageId}:`,
        error
      );
    });

    if (
      !suppressAutomations &&
      !storedContent &&
      !isBot &&
      message.msgType === MessageType.USER &&
      channel?.workspaceId &&
      channel.scopeType === ChannelScopeType.DEFAULT
    ) {
      void processMeetLinksFromChatMessage(
        // Sealed content: its meet links (facts) stand in for the text.
        typeof messageContent === 'string' ? messageContent : (sealed?.meetLinks ?? []).join(' '),
        channel.workspaceId,
        conversationId,
        message.messageId,
      ).catch(error => {
        logger.error('[ConversationService] Failed to process meet links from chat reply', {
          error: error instanceof Error ? error.message : 'Unknown error',
          conversationId,
          messageId: message.messageId,
        });
      });
    }

    // Create child conversation if replyBroadcast is true (similar to mutator logic)
    if (replyBroadcast && childConversationId) {
      // Create a new conversation for this message in the channel
      await this.conversationRepository.create({
        conversationId: childConversationId,
        channelId: conversation.channelId,
        createdBy: userId,
        createdAt: message.createdAt,
        initialMessageId: message.messageId,
        initial_message_md: await composeInitialMessageMdFor(message),
        parentMessageId: conversation.initialMessageId,
        pinned: false,
      });
      await messageMetadataService.syncParentMessageMd(childConversationId);
    }

    // Single conversations write: replyCount, lastActivityAt and replies_md were
    // three separate commits against this row, each replayed through every
    // subscribed Zero pipeline. replies_md is read immediately before the write
    // so the lost-update window stays as narrow as the previous append's was.
    const replyAppliedAt = new Date();
    await this.conversationRepository.applyThreadReply({
      conversationId,
      repliesMd: await messageMetadataService.buildRepliesMdAfterReply(
        await this.conversationRepository.findRepliesMd(conversationId),
        userId,
        message.workspaceId,
      ),
      lastActivityAt: lastActivityAt ?? replyAppliedAt,
      replyCreatedAt: createdAt === undefined ? replyAppliedAt : message.createdAt,
      markParticipantsRead,
    });

    // Update reply count for previous message's child conversation if it exists
    // This matches the mutator logic - get the most recent previous message and check if it has showInChannel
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
    // const chatMessage = {
    //   messageId: message.messageId,
    //   conversationId: message.conversationId,
    //   channelId: conversation.channelId,
    //   senderId: senderInfo.id,
    //   senderName: senderInfo.name,
    //   senderPicture: senderInfo.picture,
    //   content: message.content,
    //   msgType: message.msgType,
    //   hasAttachment: message.hasAttachment,
    //   showInChannel: replyBroadcast,
    //   attachments: processedFiles,
    //   createdAt: message.createdAt,
    // };

    // Real-time broadcast via WebSocket (using session method for now)
    // await websocketService.broadcastToSession(conversationId, 'new_message', chatMessage);

    // Also broadcast via Redis for horizontal scaling (using session method for now)
    // await redisService.broadcastMessageToSession(conversationId, chatMessage);

    // Fan out the automation `TICKET_COMMENTED` event. Fire-and-forget; the
    // helper itself filters out bot/system messages and conversations not
    // tied to a ticket, so it's safe to invoke unconditionally. Failures are
    // logged inside the helper and must not fail the message write.
    // Migration import suppresses this so bulk-imported history never fires workflows.
    if (!suppressAutomations) {
      void emitTicketCommented({
        messageId: message.messageId,
        conversationId,
        msgType: message.msgType as MessageType,
        isBot,
        userId,
        createdAt: message.createdAt,
      });
    }

    // Replies only reach automations with `includeReplies` on.
    if (!suppressAutomations && !emitsMessageReceivedViaSideEffects) {
      void emitMessageReceived({
        messageId: message.messageId,
        conversationId,
        channelId: conversation.channelId,
        msgType: message.msgType as MessageType,
        userId,
        isReply: true,
      });
    }

    return {
      conversation,
      message,
      senderInfo,
      uploadedFiles: processedFiles,
    };
  }

  /**
   * Update existing message with new content/attachments
   * Used for handling duplicate webhooks or message edits
   * Similar to addMessageToConversation but updates instead of creating
   */
  async updateMessageContent(params: UpdateMessageParams) {
    const { messageId, content, files = [], uploadedFiles = [], metadata } = params;

    // 1. Validate message exists
    const message = await this.messageRepository.findById(messageId);
    if (!message) {
      throw new Error(`Message not found: ${messageId}`);
    }

    // 2. Validate conversation exists
    const conversation = await this.conversationRepository.findById(message.conversationId);
    if (!conversation) {
      throw new Error(`Conversation not found: ${message.conversationId}`);
    }

    // Fetch channel for workspaceId (used for attachments and Vespa job routing)
    const channel = await this.channelRepository.findById(conversation.channelId);

    // 3. Handle file uploads - either from raw files or pre-uploaded files
    let processedFiles: UploadedFileResult[] = [];

    // Validate that we don't have both files and pre-uploaded files
    if (files.length > 0 && uploadedFiles.length > 0) {
      throw new Error('Cannot provide both files and uploadedFiles parameters');
    }

    if (files.length > 0) {
      // Upload new files
      try {
        let newFiles = await uploadFiles(files);
        processedFiles.push(...newFiles);
        logger.info(
          `[ConversationService] Uploaded ${processedFiles.length} files for message ${messageId}`
        );
      } catch (error) {
        logger.error(`[ConversationService] File upload failed for message ${messageId}:`, error);
        throw new Error('File upload failed');
      }
    } else if (uploadedFiles.length > 0) {
      // Use pre-uploaded files from external sources
      processedFiles.push(...uploadedFiles);
    }

    // 4. Build update data object
    interface UpdateData {
      content?: string | UnreadableString;
      metadata?: Record<string, unknown>;
      hasAttachment?: boolean;
    }

    const updateData: UpdateData = {};

    if (content !== undefined) {
      // A sealed content had its emojis inlined by compose when it was built; it is stored as it is.
      updateData.content = content instanceof UnreadableString ? content : await replaceEmojisInContent(content.trim());
    }

    if (metadata !== undefined) {
      const existingMetadata = (message.metadata as Record<string, unknown>) || {};
      updateData.metadata = { ...existingMetadata, ...metadata };
    }

    // 5. Handle attachment replacement if new files provided
    if (processedFiles.length > 0) {
      updateData.hasAttachment = true;

      // Delete old attachments only if we have new ones to replace them
      // This prevents losing attachments when just updating text
      logger.info(`[ConversationService] Replacing attachments for message ${messageId}`);
      await this.messageAttachmentRepository.deleteByMessageId(message.messageId);

      // Create new attachment records
      if (!channel?.workspaceId) {
        throw new Error(`workspaceId required: channel ${conversation.channelId} not found for attachments`);
      }
      const attachmentData: CreateMessageAttachmentInput[] = processedFiles.map((file) => ({
        entityId: message.messageId,
        entityType: AttachmentEntityType.CHAT,
        channelId: conversation.channelId,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        ...(file.attachmentId && { id: file.attachmentId }),
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl,
        width: file.width,
        height: file.height,
        uploadedByUserId: message.senderId,
        createdBy: message.senderId,
        storageProvider: config.fileStorage.provider,
        conversationId: message.conversationId,
        workspaceId: channel.workspaceId,
        metadata: file.metadata || {},
      }));
      await this.messageAttachmentRepository.createMany(attachmentData);

      // Fetch created attachments from database to get their real IDs for Vespa indexing
      const savedAttachments = await this.messageAttachmentRepository.findByMessageId(message.messageId);

      if (savedAttachments.length > 0) {
        const attachments = savedAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        this.pushVespaJobForAttachments(attachments, message.senderId, channel?.workspaceId, message.createdAt).catch(error => {
          logger.error(`[ConversationService] Error pushing Vespa job for attachments in message ${message.messageId}:`, error);
        });
      }
      logger.info(`[ConversationService] Created ${attachmentData.length} new attachments for message ${messageId}`);
    }
    // If no new files provided, keep existing attachments (don't delete)

    // 6. Update message in database
    const updatedMessage = await this.messageRepository.update(messageId, updateData);
    logger.info(
      `[ConversationService] Updated message ${messageId} in conversation ${conversation.conversationId}`
    );

    // Service-path edits (app chat, Slack, commit analysis, release reports) bypass
    // the Zero mutation processor, so dispatch the messages onUpdate here.
    if (updateData.content !== undefined) {
      buildUserQueryContext(message.senderId)
        .then(ctx =>
          new MessagesSideEffectHandler(ctx).onUpdate({
            entityId: messageId,
            entityType: 'messages',
            operation: 'update',
            previousValue: {
              messageId,
              conversationId: message.conversationId,
              senderId: message.senderId,
              msgType: message.msgType,
              content: message.content,
              isDeleted: message.isDeleted,
              channelId: conversation.channelId,
              isThreadReply: conversation.initialMessageId !== messageId,
            },
          }),
        )
        .catch(err =>
          logger.error(`[ConversationService] onUpdate dispatch failed for ${messageId}:`, err),
        );
    }

    if (conversation.initialMessageId === messageId) {
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);
    }

    // Push Vespa job for message update indexing
    this.pushVespaJobForMessage(updatedMessage.messageId, message.senderId, channel?.workspaceId, updatedMessage.createdAt).catch((error) => {
      logger.error(
        `[ConversationService] Error pushing Vespa job for message ${updatedMessage.messageId}:`,
        error
      );
    });

    // 7. Get sender info
    const senderInfo = await this.getUserInfo(message.senderId);

    // 8. Broadcast updated message via WebSocket
    const chatMessage = {
      messageId: updatedMessage.messageId,
      conversationId: updatedMessage.conversationId,
      channelId: conversation.channelId,
      senderId: senderInfo.id,
      senderName: senderInfo.name,
      senderPicture: senderInfo.picture,
      content: updatedMessage.content,
      msgType: updatedMessage.msgType,
      hasAttachment: updatedMessage.hasAttachment,
      attachments: processedFiles,
      createdAt: updatedMessage.createdAt,
    };

    logger.info(
      '[ConversationService] Broadcasting message_updated to conversation:',
      updatedMessage.conversationId,
      chatMessage
    );


    return {
      conversation,
      message: updatedMessage,
      senderInfo,
      uploadedFiles: processedFiles,
    };
  }

  /**
   * Broadcast new conversation to channel
   * EXACT extraction from conversationController.ts lines 178-200
   */
  async broadcastNewConversation(
    channelId: string,
    conversation: DbConversation,
    message: DbMessage,
    senderInfo: UserInfo,
    uploadedFiles: UploadedFileResult[]
  ): Promise<void> {
    // Build conversation message object
    const conversationMessage = {
      conversationId: conversation.conversationId,
      channelId,
      messageId: message.messageId,
      senderId: message.senderId,
      senderName: senderInfo.name,
      senderPicture: senderInfo.picture,
      content: openForSocket(message.content),
      msgType: message.msgType,
      hasAttachment: message.hasAttachment,
      attachments: uploadedFiles,
      createdAt: message.createdAt,
    };

    logger.info(
      '[ConversationService] Broadcasting new_conversation to channel:',
      channelId,
      conversationMessage
    );

    // Real-time broadcast via WebSocket (using session method for now)
    await websocketService.broadcastToSession(channelId, 'new_conversation', conversationMessage);

    // Also broadcast via Redis for horizontal scaling (using session method for now)
    await redisService.broadcastMessageToSession(channelId, conversationMessage);
  }

  /**
   * Broadcast new message to conversation
   * EXACT extraction from conversationController.ts lines 448-470
   */
  async broadcastNewMessage(
    conversation: DbConversation,
    message: DbMessage,
    senderInfo: UserInfo,
    uploadedFiles: UploadedFileResult[]
  ): Promise<void> {
    // Build chat message object
    const chatMessage = {
      messageId: message.messageId,
      conversationId: message.conversationId,
      channelId: conversation.channelId,
      senderId: message.senderId,
      senderName: senderInfo.name,
      senderPicture: senderInfo.picture,
      content: openForSocket(message.content),
      msgType: message.msgType,
      hasAttachment: message.hasAttachment,
      attachments: uploadedFiles,
      createdAt: message.createdAt,
    };

    logger.info(
      '[ConversationService] Broadcasting new_message to conversation:',
      message.conversationId,
      chatMessage
    );

    // Real-time broadcast via WebSocket (using session method for now)
    await websocketService.broadcastToSession(message.conversationId, 'new_message', chatMessage);

    // Also broadcast via Redis for horizontal scaling (using session method for now)
    await redisService.broadcastMessageToSession(message.conversationId, chatMessage);
  }
}

// Export singleton instance
export const conversationService = new ConversationService();
