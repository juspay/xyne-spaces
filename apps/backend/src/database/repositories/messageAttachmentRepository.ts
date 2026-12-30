import { DatabaseClient } from '../client';
import { type Prisma } from '@prisma/client';
import { AttachmentEntityType } from '@xyne/shared';
import { type UnreadableString } from '@xyne/spec';
import type { DbMessageAttachment } from '@/database/db';

export interface CreateMessageAttachmentInput {
  id?: string; // Supplied when the caller needs to find its own rows again
  entityId: string; // Message ID or Ticket ID
  entityType: AttachmentEntityType; // CHAT or TICKET
  /** Plain from an upload, or a sealed value (a composed name) written as it is. */
  originalFilename: string | UnreadableString;
  size: number;
  mimetype: string;
  url: string;
  thumbnailUrl?: string;
  width?: number; // Width in pixels (for images/videos)
  height?: number; // Height in pixels (for images/videos)
  uploadedByUserId: string;
  createdBy: string;
  storageProvider: string;
  conversationId: string | null;
  channelId: string | null;
  workspaceId: string;
  metadata?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  createdAt?: Date;
  uploadStatus?: string;
}

export class MessageAttachmentRepository {
  private db = DatabaseClient.getInstance();

  async create(data: CreateMessageAttachmentInput): Promise<DbMessageAttachment> {
    const attachment = await this.db.messageAttachment.create({
      data: {
        // Keep a caller-supplied id (e.g. the upload's object name).
        ...(data.id && { id: data.id }),
        entityId: data.entityId,
        entityType: data.entityType,
        originalFilename: data.originalFilename,
        size: data.size,
        mimetype: data.mimetype,
        url: data.url,
        thumbnailUrl: data.thumbnailUrl,
        width: data.width,
        height: data.height,
        uploadedByUserId: data.uploadedByUserId,
        createdBy: data.createdBy,
        storageProvider: data.storageProvider,
        conversationId: data.conversationId,
        channelId: data.channelId,
        workspaceId: data.workspaceId,
        metadata: data.metadata || {},
        ...(data.uploadStatus && { uploadStatus: data.uploadStatus }),
        ...(data.createdAt && { createdAt: data.createdAt })
      }
    });

    return attachment;
  }

  async findById(id: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findUnique({
      where: { id }
    });
  }

  async findByIds(ids: string[]): Promise<DbMessageAttachment[]> {
    if (ids.length === 0) {
      return [];
    }
    return await this.db.messageAttachment.findMany({
      where: {
        id: {
          in: ids
        }
      }
    });
  }

  async findByMessageId(messageId: string): Promise<DbMessageAttachment[]> {
    return await this.db.messageAttachment.findMany({
      where: {
        entityId: messageId,
        entityType: AttachmentEntityType.CHAT
      },
      orderBy: { createdAt: 'asc' }
    });
  }

  async findByMessageIds(messageIds: string[]): Promise<DbMessageAttachment[]> {
    if (messageIds.length === 0) {
      return [];
    }
    return await this.db.messageAttachment.findMany({
      where: {
        entityId: {
          in: messageIds,
        },
        entityType: AttachmentEntityType.CHAT,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findByEmailIds(emailIds: string[]): Promise<DbMessageAttachment[]> {
    if (emailIds.length === 0) {
      return [];
    }

    return await this.db.messageAttachment.findMany({
      where: {
        entityId: {
          in: emailIds,
        },
        entityType: AttachmentEntityType.EMAIL,
        isDeleted: false,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findTranscriptByMessageId(messageId: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        entityId: messageId,
        entityType: AttachmentEntityType.CHAT,
        metadata: {
          path: ['type'],
          equals: 'transcript'
        }
      }
    });
  }

  async findTranscriptByCallId(callId: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        entityType: AttachmentEntityType.CHAT,
        AND: [
          {
            metadata: {
              path: ['type'],
              equals: 'transcript',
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
        createdAt: 'desc', // Get the most recent one
      },
    });
  }

  async findIdentifiedTranscriptByCallId(callId: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        entityType: AttachmentEntityType.CHAT,
        AND: [
          {
            metadata: {
              path: ['type'],
              equals: 'identified_transcript',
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

  /**
   * Remove every transcript attachment (plain and identified) posted for a call and
   * return the ids of the messages they hung off, so the caller can re-check each
   * message's hasAttachment flag.
   */
  async deleteTranscriptsByCallId(callId: string): Promise<string[]> {
    const where: Prisma.MessageAttachmentWhereInput = {
      entityType: AttachmentEntityType.CHAT,
      AND: [
        { metadata: { path: ['callId'], equals: callId } },
        {
          OR: [
            { metadata: { path: ['type'], equals: 'transcript' } },
            { metadata: { path: ['type'], equals: 'identified_transcript' } },
          ],
        },
      ],
    };
    const attachments = await this.db.messageAttachment.findMany({
      where,
      select: { entityId: true },
    });
    if (attachments.length === 0) return [];

    await this.db.messageAttachment.deleteMany({ where });
    return [...new Set(attachments.map((attachment) => attachment.entityId))];
  }

  async countByMessageId(messageId: string): Promise<number> {
    return await this.db.messageAttachment.count({
      where: {
        entityId: messageId,
        entityType: AttachmentEntityType.CHAT,
      },
    });
  }

  async createMany(attachments: CreateMessageAttachmentInput[]): Promise<void> {
    await this.db.messageAttachment.createMany({
      data: attachments
    });

  }

  async deleteByMessageId(messageId: string): Promise<void> {
    await this.db.messageAttachment.deleteMany({
      where: {
        entityId: messageId,
        entityType: AttachmentEntityType.CHAT
      }
    });
  }

  async deleteDrafts(ids: string[], userId: string): Promise<void> {
    const where = { id: { in: ids }, entityType: AttachmentEntityType.DRAFT, createdBy: userId };
    const deleted = await this.db.messageAttachment.findMany({ where, select: { entityId: true } });
    await this.db.messageAttachment.deleteMany({ where });
    const draftIds = deleted.map(({ entityId }) => entityId);
    const remaining = await this.db.messageAttachment.findMany({
      where: { entityId: { in: draftIds } },
      select: { entityId: true },
    });
    const stillWithFiles = remaining.map(({ entityId }) => entityId);
    await this.db.draftMessage.updateMany({
      where: { id: { in: draftIds, notIn: stillWithFiles } },
      data: { hasAttachment: false },
    });
  }

  /** Removes the attachments owned by note-taker recordings. */
  async deleteByRecordingIds(recordingIds: string[]): Promise<void> {
    if (recordingIds.length === 0) return;
    await this.db.messageAttachment.deleteMany({
      where: {
        entityId: { in: recordingIds },
        entityType: AttachmentEntityType.RECORDING,
      },
    });
  }

  async findByTicketId(ticketId: string): Promise<DbMessageAttachment[]> {
    return await this.db.messageAttachment.findMany({
      where: {
        entityId: ticketId,
        entityType: AttachmentEntityType.TICKET
      },
      orderBy: { createdAt: 'asc' }
    });
  }

  async updateManyEntityTypeAndId(attachmentIds: string[], entityType: AttachmentEntityType, entityId: string): Promise<void> {
    await this.db.messageAttachment.updateMany({
      where: {
        id: {
          in: attachmentIds
        }
      },
      data: {
        entityType,
        entityId,
      }
    });
  }

  async findByCallId(callId: string): Promise<DbMessageAttachment[]> {
    return await this.db.messageAttachment.findMany({
      where: {
        metadata: {
          path: ['callId'],
          equals: callId,
        },
      },
    });
  }

  async findRecordingByCallId(callId: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        AND: [
          { metadata: { path: ['callId'], equals: callId } },
          { metadata: { path: ['type'], equals: 'recording' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findWhiteboardByCallId(callId: string): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        AND: [
          { metadata: { path: ['callId'], equals: callId } },
          { metadata: { path: ['type'], equals: 'whiteboard' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findWhiteboardByCallIdAndPageId(
    callId: string,
    pageId: string,
  ): Promise<DbMessageAttachment | null> {
    return await this.db.messageAttachment.findFirst({
      where: {
        AND: [
          { metadata: { path: ['callId'], equals: callId } },
          { metadata: { path: ['pageId'], equals: pageId } },
          { metadata: { path: ['type'], equals: 'whiteboard' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findByConversationId(conversationId: string): Promise<DbMessageAttachment[]> {
    return await this.db.messageAttachment.findMany({
      where: { conversationId, isDeleted: false },
      orderBy: { createdAt: 'asc' },
    });
  }

  async findByEntityIdAndType(entityId: string, entityType: AttachmentEntityType): Promise<DbMessageAttachment[]> {
    return await this.db.messageAttachment.findMany({
      where: {
        entityId,
        entityType
      },
      orderBy: { createdAt: 'asc' }
    });
  }

  async hasEmailAttachment(emailId: string): Promise<boolean> {
    const attachment = await this.db.messageAttachment.findFirst({
      where: {
        entityId: emailId,
        entityType: AttachmentEntityType.EMAIL,
        isDeleted: false,
      },
      select: { id: true },
    });
    return attachment !== null;
  }

  async updateVersion(id: string, metadata: Record<string, any>): Promise<DbMessageAttachment> { // eslint-disable-line @typescript-eslint/no-explicit-any
    // Increment version in metadata
    const currentVersion = (metadata.version as number) || 0;

    return await this.db.messageAttachment.update({
      where: { id },
      data: {
        metadata: {
          ...metadata,
          version: currentVersion + 1
        }
      },
    });
  }

  async update(id: string, data: Partial<CreateMessageAttachmentInput>): Promise<DbMessageAttachment> {
    return await this.db.messageAttachment.update({
      where: { id },
      data: {
        ...(data.url && { url: data.url }),
        ...(data.size !== undefined && { size: data.size }),
        ...(data.metadata && { metadata: data.metadata }),
        ...(data.originalFilename && { originalFilename: data.originalFilename }),
        ...(data.mimetype && { mimetype: data.mimetype }),
        ...(data.thumbnailUrl && { thumbnailUrl: data.thumbnailUrl }),
        ...(data.width && { width: data.width }),
        ...(data.height && { height: data.height }),
      }
    });
  }

}
