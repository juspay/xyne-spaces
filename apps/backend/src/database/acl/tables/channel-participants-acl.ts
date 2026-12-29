import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import {
  getAccessibleChannelIds,
  hasGuestChannelAccess,
  isGuestContext,
} from './channel-access-helper'
import type { Db } from '@/database/db';

export class ChannelParticipantsACL extends BaseQueryACL<
  Prisma.ChannelParticipantWhereInput,
  Prisma.ChannelParticipantUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ChannelParticipantWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const channelIds = await getAccessibleChannelIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        AND: [
          {
            OR: [
              { userId: this.ctx.userId },
              { channelId: { in: channelIds } },
            ],
          },
          { channel: { workspaceId: this.ctx.workspaceId ?? '' } },
        ],
      }
    }

    return {
      AND: [
        {
          OR: [
            { userId: this.ctx.userId },
            {
              channel: {
                OR: [
                  { visibility: 'PUBLIC' },
                  { participants: { some: { userId: this.ctx.userId } } },
                ],
              },
            },
          ],
        },
        { channel: { workspaceId: this.ctx.workspaceId } },
      ],
    }
  }

  async getMutateWhere(): Promise<Prisma.ChannelParticipantWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      OR: [
        { userId: this.ctx.userId },
        { channel: { participants: { some: { userId: this.ctx.userId, role: 'ADMIN' } } } },
        // A workspace admin manages the workspace's guests in any of its channels.
        ...(this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER'
          ? [{ user: { role: 'GUEST', workspaceId: this.ctx.workspaceId } }]
          : []),
      ],
    }
  }

  async canCreate(data: Prisma.ChannelParticipantUncheckedCreateInput): Promise<boolean> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: data.channelId, workspaceId: this.ctx.workspaceId },
      select: { isArchived: true, scopeType: true, visibility: true, createdBy: true },
    })
    if (!channel) return false
    if (channel.isArchived) return false
    if (data.userId !== this.ctx.userId) {
      const target = await this.prisma.user.findFirst({
        where: { id: data.userId, workspaceId: this.ctx.workspaceId },
        select: { id: true },
      })
      if (!target) return false
    }
    if (channel.scopeType === 'DM') {
      const existingCount = await this.prisma.channelParticipant.count({
        where: { channelId: data.channelId },
      })
      if (existingCount >= 2) return false
    }
    if (channel.visibility === 'PUBLIC') return true
    const existing = await this.prisma.channelParticipant.findFirst({
      where: { channelId: data.channelId, userId: this.ctx.userId },
      select: { id: true },
    })
    if (existing !== null) return true
    if (data.userId !== this.ctx.userId) return false
    // A new private channel or DM has no members, so its creator joins first. Only while it is
    // empty: a creator who was removed later must not be able to add themselves back.
    if (channel.createdBy === this.ctx.userId) {
      const members = await this.prisma.channelParticipant.count({ where: { channelId: data.channelId } })
      if (members === 0) return true
    }
    // A guest reaching the channel by grant has no row here yet, so joining
    // would otherwise be impossible. They may add only themselves.
    return hasGuestChannelAccess(this.prisma, this.ctx, data.channelId)
  }
}
