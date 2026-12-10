import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { getAccessibleChannelIds, hasGuestChannelAccess, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class ReactionCountsACL extends BaseQueryACL<
  Prisma.ReactionCountWhereInput,
  Prisma.ReactionCountUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ReactionCountWhereInput> {
    if (isGuestContext(this.ctx)) {
      const channelIds = await getAccessibleChannelIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        message: {
          conversation: {
            channel: {
              workspaceId: this.ctx.workspaceId ?? '',
              id: { in: channelIds },
            },
          },
        },
      }
    }

    return {
      message: {
        conversation: {
          channel: {
            AND: [
              { workspaceId: this.ctx.workspaceId },
              {
                OR: [
                  { visibility: 'PUBLIC' },
                  { participants: { some: { userId: this.ctx.userId } } },
                ],
              },
            ],
          },
        },
      },
    }
  }

  async getMutateWhere(): Promise<Prisma.ReactionCountWhereInput> {
    // A guest reacts only in channels they have access to, public ones included.
    if (isGuestContext(this.ctx)) {
      return { workspaceId: this.ctx.workspaceId, ...(await this.getWhereClause()) }
    }

    return {
      workspaceId: this.ctx.workspaceId,
      message: {
        conversation: {
          channel: {
            AND: [
              { workspaceId: this.ctx.workspaceId },
              {
                OR: [
                  { visibility: 'PUBLIC' },
                  { participants: { some: { userId: this.ctx.userId } } },
                ],
              },
            ],
          },
        },
      },
    }
  }

  async canCreate(data: Prisma.ReactionCountUncheckedCreateInput): Promise<boolean> {
    const message = await this.prisma.message.findFirst({
      where: { messageId: data.messageId },
      select: {
        conversation: {
          select: {
            channel: {
              select: {
                id: true,
                workspaceId: true,
                visibility: true,
                participants: {
                  where: { userId: this.ctx.userId },
                  select: { userId: true },
                },
              },
            },
          },
        },
      },
    })
    const channel = message?.conversation?.channel
    if (!channel) return false
    if (channel.workspaceId !== this.ctx.workspaceId) return false
    // A guest reacts only in channels they have access to, public ones included.
    if (isGuestContext(this.ctx)) return hasGuestChannelAccess(this.prisma, this.ctx, channel.id)
    if (channel.visibility === 'PUBLIC') return true
    return channel.participants.length > 0
  }
}
