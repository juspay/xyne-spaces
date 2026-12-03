/**
 * Email Channel Preference Repository
 * Database operations for EmailChannelPreference model
 */

import { DatabaseClient } from '../client';
import { isDeskChannelType, EmailMergeMode, DeskType } from '@xyne/shared';
import type { DbEmailChannelPreference } from '@/database/db';

export class EmailChannelPreferenceRepository {
  private db = DatabaseClient.getInstance();

  /**
   * Validates that the channel is a desk type
   * @throws Error if channel is not a desk type or doesn't exist
   */
  private async validateEmailChannel(channelId: string): Promise<{ workspaceId: string }> {
    const channel = await this.db.channel.findUnique({
      where: { id: channelId },
      select: { type: true, id: true, workspaceId: true },
    });

    if (!channel) {
      throw new Error(`Channel with id ${channelId} not found`);
    }

    if (!isDeskChannelType(channel.type)) {
      throw new Error(
        `Channel ${channelId} is not a desk channel. EmailChannelPreference can only be created for desk channels. Current type: ${channel.type}`
      );
    }

    return { workspaceId: channel.workspaceId };
  }

  /**
   * Find preference by channel ID
   */
  async findByChannelId(channelId: string): Promise<DbEmailChannelPreference | null> {
    return await this.db.emailChannelPreference.findUnique({
      where: { channelId },
    });
  }

  /**
   * Batch check which channels this user owns (desk owner)
   * Returns a Set of channel IDs whose preference's ownerUserId matches
   */
  async findOwnedChannelIds(channelIds: string[], ownerUserId: string): Promise<Set<string>> {
    if (channelIds.length === 0) {
      return new Set<string>();
    }

    const preferences = await this.db.emailChannelPreference.findMany({
      where: {
        channelId: {
          in: channelIds,
        },
        ownerUserId,
      },
      select: {
        channelId: true,
      },
    });

    return new Set(preferences.map(p => p.channelId));
  }

  /** Batch read each desk's metricsMinAccess. */
  async findMetricsMinAccess(channelIds: string[]): Promise<Map<string, string | null>> {
    const preferences = await this.db.emailChannelPreference.findMany({
      where: { channelId: { in: channelIds } },
      select: { channelId: true, metricsMinAccess: true },
    });

    return new Map(preferences.map(p => [p.channelId, p.metricsMinAccess]));
  }

  /**
   * Create email channel preference
   * @throws Error if channel is not of type EMAIL
   */
  async create(data: {
    channelId: string;
    deskType: DeskType;
    ownerUserId?: string;
    assigneeUserGroupId?: string;
    boardId?: string;
    sendAsEmail?: string | null;
    emailMergeMode?: EmailMergeMode;
    dlEmail?: string;
    workspaceId?: string;
  }) {
    const { workspaceId } = await this.validateEmailChannel(data.channelId);

    return await this.db.emailChannelPreference.create({
      data: { ...data, workspaceId },
    });
  }

  /**
   * Update email channel preference
   * @throws Error if channel is not of type EMAIL
   */
  async update(
    channelId: string,
    data: {
      ownerUserId?: string;
      assigneeUserGroupId?: string;
      boardId?: string;
      sendAsEmail?: string | null;
      emailMergeMode?: EmailMergeMode;
    }
  ) {
    await this.validateEmailChannel(channelId);

    return await this.db.emailChannelPreference.update({
      where: { channelId },
      data,
    });
  }

  /**
   * Upsert email channel preference (one entry per channel)
   * @throws Error if channel is not of type EMAIL
   */
  async upsert(data: {
    channelId: string;
    deskType: DeskType;
    ownerUserId?: string;
    assigneeUserGroupId?: string;
    boardId?: string;
    sendAsEmail?: string | null;
    emailMergeMode?: EmailMergeMode;
    dlEmail?: string;
    workspaceId?: string;
  }) {
    const { workspaceId } = await this.validateEmailChannel(data.channelId);

    return await this.db.emailChannelPreference.upsert({
      where: { channelId: data.channelId },
      create: { ...data, workspaceId },
      update: {
        ...(data.ownerUserId !== undefined && { ownerUserId: data.ownerUserId }),
        ...(data.assigneeUserGroupId !== undefined && { assigneeUserGroupId: data.assigneeUserGroupId }),
        ...(data.boardId !== undefined && { boardId: data.boardId }),
        ...(data.sendAsEmail !== undefined && { sendAsEmail: data.sendAsEmail }),
        ...(data.emailMergeMode !== undefined && {
          emailMergeMode: data.emailMergeMode,
        }),
      },
    });
  }

  /**
   * Delete email channel preference
   */
  async delete(channelId: string) {
    return await this.db.emailChannelPreference.delete({
      where: { channelId },
    });
  }
}
