import { BaseRepository } from './base';
import { QueryOptions } from '@/types/database';
import { withWorkspaceScope } from '@/database/tenant/context';
import type { Db, DbChannelUserStatus } from '@/database/db';

type TransactionClient = Parameters<Parameters<Db['$transaction']>[0]>[0];

export interface CreateChannelUserStatusInput {
  channelId: string;
  userId: string;
  lastViewedAt?: Date;
  lastViewedConversationId?: string;
  isStarred?: boolean;
  isClosed?: boolean;
  conversationSeenCutoffAt?: Date,
}

export interface UpdateChannelUserStatusInput {
  lastViewedAt?: Date;
  lastViewedConversationId?: string;
  isStarred?: boolean;
  isClosed?: boolean;
  conversationSeenCutoffAt?: Date,
}

export interface ChannelUserStatusFilters {
  channelId?: string;
  userId?: string;
  isStarred?: boolean;
  isClosed?: boolean;
  includeDeleted?: boolean;
}

export class ChannelUserStatusRepository extends BaseRepository<DbChannelUserStatus, CreateChannelUserStatusInput, UpdateChannelUserStatusInput> {
  constructor() {
    super('channelUserStatus')
  }

  private async getConversationSeenCutoffAt(channelId: string, fallbackDate: Date): Promise<Date> {
    const seenConversations = await this.db.conversation.findMany({
      where: {
        channelId,
        createdAt: { lte: fallbackDate },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: { createdAt: true },
    });

    return seenConversations[seenConversations.length - 1]?.createdAt ?? null;
  }

  private async getChannelWorkspaceId(channelId: string): Promise<string> {
    const channel = await this.db.channel.findUniqueOrThrow({
      where: { id: channelId },
      select: { workspaceId: true },
    });
    return channel.workspaceId;
  }

  /**
   * Create a new channel user status record
   */
  async create(data: CreateChannelUserStatusInput): Promise<DbChannelUserStatus> {
    const now = new Date();
    const lastViewedAt = data.lastViewedAt ?? now;
    const conversationSeenCutoffAt = await this.getConversationSeenCutoffAt(
      data.channelId,
      lastViewedAt,
    );
    const workspaceId = await this.getChannelWorkspaceId(data.channelId);

    return this.db.channelUserStatus.create({
      data: {
        channelId: data.channelId,
        workspaceId,
        userId: data.userId,
        lastViewedAt,
        conversationSeenCutoffAt,
        lastViewedConversationId: data.lastViewedConversationId,
        isStarred: data.isStarred ?? false,
        isClosed: data.isClosed ?? false,
      },
    });
  }

    async findById(id: string): Promise<DbChannelUserStatus | null> {
      return await this.db.channelUserStatus.findUnique({
        where: { 
          id,
          isDeleted: false 
        }
      });
    }
  
    async findMany(options?: QueryOptions): Promise<DbChannelUserStatus[]>;
    async findMany(filters?: ChannelUserStatusFilters): Promise<DbChannelUserStatus[]>;
    async findMany(optionsOrFilters?: QueryOptions | ChannelUserStatusFilters): Promise<DbChannelUserStatus[]> {
      const filters = optionsOrFilters as ChannelUserStatusFilters;
      const where: any = {};
  
      if (filters?.channelId) {
        where.channelId = filters.channelId;
      }
  
      if (filters?.userId) {
        where.userId = filters.userId;
      }
  
      if (filters?.isStarred) {
        where.isStarred = filters.isStarred;
      }

      if (filters?.isClosed) {
        where.isClosed = filters.isClosed;
      }

      if (!filters?.includeDeleted) {
        where.isDeleted = false;
      }
  
      return await this.db.channelUserStatus.findMany({
        where,
        orderBy: {
          lastViewedAt: 'desc'
        }
      });
    }

  /**
   * Find status by channel and user (excluding soft deleted)
   */
  async findByChannelAndUser(channelId: string, userId: string): Promise<DbChannelUserStatus | null> {
    return this.db.channelUserStatus.findFirst({
      where: {
        channelId,
        userId,
        isDeleted: false,
      },
    });
  }

  /**
   * Update status record
   */
  async update(id: string, data: UpdateChannelUserStatusInput): Promise<DbChannelUserStatus> {
    return this.db.channelUserStatus.update({
      where: { id },
      data: {
        ...data,
        updatedAt: new Date(),
      },
    });
  }

  /**
   * Update or create status record (upsert)
   */
  async upsert(
    channelId: string,
    userId: string,
    data: UpdateChannelUserStatusInput,
    tx: TransactionClient
  ): Promise<DbChannelUserStatus> {
    const now = new Date();
    const lastViewedAt = data.lastViewedAt ?? now;
    const conversationSeenCutoffAt = await this.getConversationSeenCutoffAt(channelId, lastViewedAt);
    const workspaceId = await this.getChannelWorkspaceId(channelId);

    return tx.channelUserStatus.upsert({
      where: {
        channelId_userId: {
          channelId,
          userId,
        },
      },
      update: {
        ...data,
        ...(data.lastViewedAt && { conversationSeenCutoffAt }),
        updatedAt: now,
      },
      create: {
        channelId,
        workspaceId,
        userId,
        lastViewedAt,
        conversationSeenCutoffAt,
        lastViewedConversationId: data.lastViewedConversationId,
        isStarred: data.isStarred ?? false,
        isClosed: data.isClosed ?? false,
        updatedAt: now,
      },
    });
  }

  /**
   * Update last viewed timestamp and conversation
   */
  async updateLastViewed(
    channelId: string,
    userId: string,
    lastViewedAt: Date,
    lastViewedConversationId: string | undefined,
    tx: TransactionClient
  ): Promise<DbChannelUserStatus> {
    const now = new Date();
    const viewedAt = lastViewedAt ?? now;
    const conversationSeenCutoffAt = await this.getConversationSeenCutoffAt(channelId, viewedAt);

    return this.upsert(channelId, userId,{    
        lastViewedAt: viewedAt,
        conversationSeenCutoffAt,
        lastViewedConversationId,
    }, tx);
  }

  async findParticipant(channelId: string, userId: string): Promise<DbChannelUserStatus | null> {
    return await this.db.channelUserStatus.findUnique({
      where: {
        channelId_userId: {
          channelId,
          userId
        }
      }
    });
  }

  /**
   * Toggle starred status
   */
  async toggleStarred(channelId: string, userId: string): Promise<DbChannelUserStatus> {
    const existing = await this.findByChannelAndUser(channelId, userId);
    if (!existing) {
      throw new Error('Channel user status not found');
    }

    return this.update(existing.id, {
      isStarred: !existing.isStarred,
    });
  }

  /**
   * Set closed status
   */
  async setClosedStatus(
    channelId: string,
    userId: string,
    isClosed: boolean,
    tx: TransactionClient
  ): Promise<DbChannelUserStatus> {
    return this.upsert(channelId, userId, {
      isClosed,
    }, tx);
  }

  /**
   * Reopen all closed DM participants for a channel
   * Used when new messages are sent to DMs
   */
  async reopenForAllParticipants(channelId: string): Promise<void> {
    // Keyed on the channel: every participant's row is reopened, not just the sender's.
    await withWorkspaceScope(() =>
      this.db.channelUserStatus.updateMany({
        where: {
          channelId,
          isClosed: true,
        },
        data: {
          isClosed: false,
          updatedAt: new Date(),
        },
      }),
    );
  }

  /**
   * Get all statuses for a user in specific channels
   */
  async findByUserAndChannels(
    userId: string,
    channelIds: string[]
  ): Promise<DbChannelUserStatus[]> {
    return this.db.channelUserStatus.findMany({
      where: {
        userId,
        channelId: {
          in: channelIds,
        },
      },
    });
  }

  /**
   * Get all statuses for a channel
   */
  async findByChannel(channelId: string): Promise<DbChannelUserStatus[]> {
    return this.db.channelUserStatus.findMany({
      where: {
        channelId,
      },
    });
  }

  /**
   * Delete status record
   */
  async delete(id: string): Promise<DbChannelUserStatus> {
    return await this.db.channelUserStatus.delete({
      where: { id },
    });
  }

  /**
   * Delete status record by channel and user
   */
  async deleteByChannelAndUser(channelId: string, userId: string): Promise<void> {
    await this.db.channelUserStatus.delete({
      where: {
        channelId_userId: {
          channelId,
          userId,
        },
      },
    });
  }
}
