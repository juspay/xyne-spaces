import { BaseRepository } from './base';
import { PaginationOptions, PaginatedResult, QueryOptions } from '@/types/database';
import { sanitizeMessageContent } from '@/utils/contentUtils';
import { getMessageContentLength, isEncryptedField, MAX_MESSAGE_CONTENT_LENGTH, MessageType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import type { DbMessage } from '@/database/db';

//import { queueMessageIngestion } from '@/queues/vespaQueue';

//import { extractAllMentions } from '@/utils/mentionParser';
export interface CreateMessageInput {
  /** Caller-supplied id, so a conversation can reference the message before it exists. */
  messageId?: string;
  conversationId: string;
  childConversationId?: string;
  senderId: string;
  content: string | UnreadableString;
  msgType?: MessageType; // 'USER' | 'BOT'
  hasAttachment?: boolean;
  showInChannel?: boolean;
  visibleTo?: string | null; // null = public, userId = visible only to that user
  metadata?: Record<string, any>;
  workspaceId?: string; // denormalized tenant key; resolved from the conversation when omitted
  createdAt?: Date; // Optional custom timestamp for migrations
  /** Visible length of `content` when it is ciphertext (the encryption service's text extractor). */
  contentLength?: number;
}

export interface UpdateMessageInput {
  content?: string | UnreadableString;
  childConversationId?: string;
  msgType?: MessageType;
  hasAttachment?: boolean;
  edited?: boolean;
  visibleTo?: string | null;
  metadata?: Record<string, any>;
}

export interface MessageFilters {
  conversationId?: string;
  senderId?: string;
  msgType?: string;
  hasAttachment?: boolean;
  before?: Date; // Messages before this timestamp
  after?: Date;  // Messages after this timestamp
  userId?: string; // For visibility filtering
}

export class MessageRepository extends BaseRepository<DbMessage, CreateMessageInput, UpdateMessageInput> {
  constructor() {
    super('message');
  }

  async findByIds(ids: string[]): Promise<DbMessage[]> {
    if (ids.length === 0) {
      return [];
    }
    return await this.db.message.findMany({
      where: {
        messageId: {
          in: ids,
        },
      },
    });
  }

  /**
   * Find an existing bot summary message for a specific call
   */
  async findSummaryByCallId(conversationId: string, callId: string): Promise<DbMessage | null> {
    return await this.db.message.findFirst({
      where: {
        conversationId,
        msgType: MessageType.BOT,
        AND: [
          {
            metadata: {
              path: ['messageSubtype'],
              equals: 'call_summary',
            },
          },
          {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        ],
      },
      orderBy: {
        createdAt: 'desc', // Get the most recent summary
      },
    });
  }

  // Markdown messages render via rehype-raw on the client (raw HTML executes),
  // A sealed content was cleaned by compose when it was built (markdownContentTemplate).
  private sanitizeMarkdownContent(data: { content?: string | UnreadableString; metadata?: Record<string, any> | null }): void {
    if (data.metadata?.contentFormat === 'markdown' && typeof data.content === 'string' && data.content) {
      data.content = sanitizeMessageContent(data.content);
    }
  }

  /**
   * Validates message content length using the shared getMessageContentLength,
   * the same measurement the client composer uses. Content is stored as HTML,
   * but the limit applies to the visible (HTML-stripped) character count — so a
   * message accepted client-side is never rejected here purely due to markup.
   */
  private validateContentLength(content: string, maxLength: number = MAX_MESSAGE_CONTENT_LENGTH): void {
    this.validateVisibleLength(getMessageContentLength(content), maxLength);
  }

  private validateVisibleLength(length: number, maxLength: number = MAX_MESSAGE_CONTENT_LENGTH): void {
    if (length > maxLength) {
      throw new Error(`content must be less than ${maxLength} characters`);
    }
  }

  async findNotesCanvasByCallId(conversationId: string, callId: string): Promise<DbMessage | null> {
    return await this.db.message.findFirst({
      where: {
        conversationId,
        msgType: MessageType.BOT,
        AND: [
          {
            metadata: {
              path: ['messageSubtype'],
              equals: 'recording_notes',
            },
          },
          {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        ],
      },
    });
  }

  /**
   * Resolve the workspaceId to denormalize onto a message row: caller-supplied
   * value, or (default) the owning conversation's workspaceId.
   */
  private async resolveMessageWorkspaceId(data: CreateMessageInput): Promise<string> {
    if (data.workspaceId) return data.workspaceId;
    const conversation = await this.db.conversation.findUnique({
      where: { conversationId: data.conversationId },
      select: { workspaceId: true },
    });
    if (!conversation) {
      throw new Error(`workspaceId required: conversation ${data.conversationId} not found`);
    }
    return conversation.workspaceId;
  }

  async create(data: CreateMessageInput): Promise<DbMessage> {

      await this.validateString(data.conversationId, 'conversationId');
    await this.validateString(data.senderId, 'senderId');
    
    // Content is required unless there are attachments OR it's a SYSTEM message with metadata
    const isSystemMessageWithMetadata = data.msgType === MessageType.SYSTEM && data.metadata;
    // A sealed content (a box) has no text to look at here: it is checked like stored ciphertext,
    // by the length the encryption service measured when the caller passes it.
    const sealed = data.content instanceof UnreadableString;
    const text = typeof data.content === 'string' ? data.content : undefined;
    if (!data.hasAttachment && !isSystemMessageWithMetadata && !sealed && (!text || text.trim() === '')) {
      throw new Error('content is required when no attachments are present');
    }
    if (sealed && data.contentLength !== undefined) {
      this.validateVisibleLength(data.contentLength);
    }

    // Validate content if provided
    if (text && text.trim() !== '') {
      await this.validateString(text, 'content');
      // Ciphertext has no visible length to measure. A caller that turned plaintext into it
      // passes the length the encryption service measured with the same rule (derived
      // `text.length`); ciphertext copied from a stored row was checked when first written.
      if (!isEncryptedField(text)) {
        this.validateContentLength(text); // Max 10k visible characters
      } else if (data.contentLength !== undefined) {
        this.validateVisibleLength(data.contentLength);
      }
    }

    if (data.msgType) {
      await this.validateEnum(data.msgType, 'msgType', ['USER', 'BOT', 'SYSTEM', 'FORWARDED']);
    }

    this.sanitizeMarkdownContent(data);

     const workspaceId = await this.resolveMessageWorkspaceId(data);
     const result = await this.db.message.create({
        data: {
          ...(data.messageId && { messageId: data.messageId }),
          conversationId: data.conversationId,
          senderId: data.senderId,
          workspaceId,
          content: data.content,
          msgType: data.msgType || 'USER',
          hasAttachment: data.hasAttachment || false,
          showInChannel: data.showInChannel ?? false,
          visibleTo: data.visibleTo ?? null,
          childConversationId: data.childConversationId,
          metadata: data.metadata,
          ...(data.createdAt && { createdAt: data.createdAt }),
        }
      });

      return result;
  }

  async findById(id: string): Promise<DbMessage | null> {
    return await this.db.message.findUnique({
      where: { messageId: id }
    });
  }

  async findMany(options?: QueryOptions): Promise<DbMessage[]>;
  async findMany(filters?: MessageFilters): Promise<DbMessage[]>;
  async findMany(optionsOrFilters?: QueryOptions | MessageFilters): Promise<DbMessage[]> {
    const filters = optionsOrFilters as MessageFilters;
    const where: any = {};

    if (filters?.conversationId) {
      where.conversationId = filters.conversationId;
    }

    if (filters?.senderId) {
      where.senderId = filters.senderId;
    }

    if (filters?.msgType) {
      where.msgType = filters.msgType;
    }

    if (filters?.hasAttachment !== undefined) {
      where.hasAttachment = filters.hasAttachment;
    }

    if (filters?.before || filters?.after) {
      where.createdAt = {};
      if (filters.before) {
        where.createdAt.lt = filters.before;
      }
      if (filters.after) {
        where.createdAt.gt = filters.after;
      }
    }

    // Visibility filter: show messages where visibleTo is null OR equals userId
    if (filters?.userId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: filters.userId }
      ];
    }

    return await this.db.message.findMany({
      where,
      orderBy: {
        createdAt: 'asc'
      }
    });
  }

  async update(id: string, data: UpdateMessageInput): Promise<DbMessage> {
    // A sealed content (a box) has no text to look at: it is checked when it was composed.
    if (typeof data.content === 'string' && data.content) {
      await this.validateString(data.content, 'content');
      // As on create: ciphertext has no visible length to measure (its own length is not the
      // text's), so it is not checked here.
      if (!isEncryptedField(data.content)) {
        this.validateContentLength(data.content); // Max 10k visible characters
      }
    }

    if (data.msgType) {
      await this.validateEnum(data.msgType, 'msgType', ['USER', 'BOT', 'SYSTEM', 'FORWARDED']);
    }

    this.sanitizeMarkdownContent(data);

    const result = await this.db.message.update({
      where: { messageId: id },
      data
    });


    return result;
  }

  async delete(id: string): Promise<DbMessage> {
    const result = await this.db.message.delete({
      where: { messageId: id }
    });

    // Queue message deletion from Vespa - only need ID
    // try {
    //   await queueMessageIngestion({ messageId: result.messageId }, 'delete');
    // } catch (error) {
    //   logger.error(`[VESPA-FLOW] Failed to queue message deletion for Vespa: ${result.messageId}`, error);
    //   // Don't throw - message is still deleted in DB
    // }

    return result;
  }

  // Chat-specific methods
  async getConversationMessages(
    conversationId: string,
    userId?: string,
    options?: PaginationOptions & { before?: Date }
  ): Promise<PaginatedResult<DbMessage> | DbMessage[]> {
    const where: any = { conversationId };

    if (options?.before) {
      where.createdAt = { lt: options.before };
    }

    // Visibility filter: show messages where visibleTo is null OR equals userId
    if (userId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: userId }
      ];
    }

    if (options && options.page && options.pageSize) {
      return await this.paginate(
        () => this.db.message.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          ...this.buildPaginationQuery(options)
        }),
        () => this.db.message.count({ where }),
        options
      );
    }

    return await this.db.message.findMany({
      where,
      orderBy: { createdAt: 'asc' }
    });
  }

  async findManyWithCursor(
    conversationId: string,
    limit: number,
    cursor?: { messageId: string; createdAt: number }
  ): Promise<Array<{ messageId: string; conversationId: string; content: UnreadableString; senderId: string; createdAt: Date; hasAttachment: boolean }>> {
    const where: any = { conversationId };

    if (cursor) {
      where.OR = [
        { createdAt: { lt: new Date(cursor.createdAt) } },
        {
          createdAt: new Date(cursor.createdAt),
          messageId: { lt: cursor.messageId }
        }
      ];
    }

    return await this.db.message.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        messageId: true,
        conversationId: true,
        content: true,
        senderId: true,
        createdAt: true,
        hasAttachment: true,
      },
    });
  }

  async getRecentMessages(conversationId: string, userId?: string, limit: number = 50): Promise<DbMessage[]> {
    const where: any = { conversationId };

    // Visibility filter: show messages where visibleTo is null OR equals userId
    if (userId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: userId }
      ];
    }

    return await this.db.message.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit
    });
  }

  async getUserMessageCount(userId: string, conversationId?: string, requestingUserId?: string): Promise<number> {
    const where: any = { senderId: userId };

    if (conversationId) {
      where.conversationId = conversationId;
    }

    // Visibility filter: count only messages visible to requestingUserId
    if (requestingUserId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: requestingUserId }
      ];
    }

    return await this.db.message.count({ where });
  }

  async getConversationMessageCount(conversationId: string, userId?: string): Promise<number> {
    const where: any = { conversationId };

    // Visibility filter: count only messages visible to userId
    if (userId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: userId }
      ];
    }

    return await this.db.message.count({ where });
  }

  async deleteConversationMessages(conversationId: string): Promise<number> {
    const result = await this.db.message.deleteMany({
      where: { conversationId }
    });
    return result.count;
  }

  async searchMessages(conversationId: string, searchTerm: string, userId?: string, limit: number = 20): Promise<DbMessage[]> {
    const where: any = {
      conversationId,
      content: {
        contains: searchTerm,
        mode: 'insensitive'
      }
    };

    // Visibility filter: show messages where visibleTo is null OR equals userId
    if (userId) {
      where.OR = [
        { visibleTo: null },
        { visibleTo: userId }
      ];
    }

    return await this.db.message.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit
    });
  }

  async getMessagesWithAttachments(conversationId: string): Promise<DbMessage[]> {
    return await this.db.message.findMany({
      where: {
        conversationId,
        hasAttachment: true
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  async getChannelMessages(_channelId: string, limit: number = 100): Promise<DbMessage[]> {
    // Get all conversations for this channel, then their messages
    // This requires joining through conversations
    return await this.db.message.findMany({
      where: {
        // We'll need to join with Conversation table
        // For now, this is a placeholder
      },
      orderBy: { createdAt: 'desc' },
      take: limit
    });
  }

  async createWithExecutionId(data: CreateMessageInput, executionId: string): Promise<DbMessage> {
    await this.validateString(data.conversationId, 'conversationId');
    await this.validateString(data.senderId, 'senderId');
    
    const sealedContent = data.content instanceof UnreadableString;
    const plainContent = typeof data.content === 'string' ? data.content : undefined;
    if (!data.hasAttachment && !sealedContent && (!plainContent || plainContent.trim() === '')) {
      throw new Error('content is required when no attachments are present');
    }
    if (sealedContent && data.contentLength !== undefined) {
      this.validateVisibleLength(data.contentLength);
    }

    if (plainContent && plainContent.trim() !== '') {
      await this.validateString(plainContent, 'content');
      this.validateContentLength(plainContent); // Max 10k visible characters
    }

    if (data.msgType) {
      await this.validateEnum(data.msgType, 'msgType', ['USER', 'BOT', 'SYSTEM', 'FORWARDED']);
    }

    this.sanitizeMarkdownContent(data);

    const workspaceId = await this.resolveMessageWorkspaceId(data);
    const result = await this.db.message.create({
      data: {
        messageId: executionId,
        conversationId: data.conversationId,
        senderId: data.senderId,
        workspaceId,
        content: data.content || '',
        msgType: data.msgType || 'USER',
        hasAttachment: data.hasAttachment || false,
        showInChannel: data.showInChannel ?? false,
        visibleTo: data.visibleTo ?? null,
        metadata: data.metadata,
      }
    });

    return result;
  }

  /**
   * Get the conversationId for a given messageId
   * Used for reaction broadcasting to determine which conversation to broadcast to
   */
  async getConversationIdByMessageId(messageId: string): Promise<string | null> {
    const message = await this.db.message.findUnique({
      where: { messageId },
      select: { conversationId: true }
    });
    return message?.conversationId || null;
  }

  /**
   * Get the most recent message before a given timestamp in a conversation
   * Used for showInChannel reply count updates
   */
  async getMostRecentPreviousMessage(conversationId: string, beforeTimestamp: Date): Promise<DbMessage | null> {
    const message = await this.db.message.findFirst({
      where: {
        conversationId,
        createdAt: {
          lt: beforeTimestamp,
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    return message;
  }

  /**
   * The call's own "started a call" message. Forwards and app messages can carry the same
   * callId metadata in other channels, so the id stored on the call decides. Calls without a
   * stored id fall back to a system message in the channel the call posts to.
   */
  async findHeadMessageByCallId(callId: string): Promise<DbMessage | null> {
    const call = await this.db.call.findUnique({
      where: { externalId: callId },
      select: { channelId: true, callUpdatesChannel: true, metadata: true },
    });
    if (!call) return null;

    const systemMessageId = (call.metadata as { systemMessageId?: string } | null)?.systemMessageId;
    if (systemMessageId) {
      return await this.db.message.findUnique({ where: { messageId: systemMessageId } });
    }

    const channelId = call.callUpdatesChannel ?? call.channelId;
    if (!channelId) return null;
    return await this.db.message.findFirst({
      where: {
        msgType: MessageType.SYSTEM,
        senderId: 'system',
        conversation: { channelId },
        AND: [
          { metadata: { path: ['callId'], equals: callId } },
          { metadata: { path: ['isCallMessage'], equals: true } },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Find all existing ticket batch messages for a specific call, ordered by creation time.
   */
  async findTicketsByCallId(conversationId: string, callId: string): Promise<DbMessage[]> {
    return await this.db.message.findMany({
      where: {
        conversationId,
        msgType: MessageType.BOT,
        AND: [
          {
            metadata: {
              path: ['messageSubtype'],
              equals: 'call_suggested_tickets',
            },
          },
          {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        ],
      },
      orderBy: {
        createdAt: 'asc',
      },
    });
  }

  /**
   * Find an existing detailed summary message for a call.
   */
  async findExistingDetailedSummaryMessage(
    conversationId: string,
    callId: string
  ): Promise<DbMessage | null> {
    return await this.db.message.findFirst({
      where: {
        conversationId,
        msgType: MessageType.BOT,
        AND: [
          {
            metadata: {
              path: ['messageSubtype'],
              equals: 'call_detailed_summary',
            },
          },
          {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        ],
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async findExistingReleaseReportMessage(
    conversationId: string,
    releaseTicketId: string,
  ): Promise<DbMessage | null> {
    return await this.db.message.findFirst({
      where: {
        conversationId,
        isDeleted: false,
        AND: [
          {
            metadata: {
              path: ['messageSubtype'],
              equals: 'release_report',
            },
          },
          {
            metadata: {
              path: ['releaseTicketId'],
              equals: releaseTicketId,
            },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findLastMessage(filters: MessageFilters): Promise<DbMessage | null> {
  return await this.db.message.findFirst({
    where: {
      conversationId: filters.conversationId,
      senderId: filters.senderId,
      
    },
    orderBy: { createdAt: 'desc' },
  });
}
}
