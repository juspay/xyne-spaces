import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import {
  getAccessibleChannelIds,
  hasGuestChannelAccess,
  isGuestContext,
} from './channel-access-helper'
import type { Db } from '@/database/db';

export class ReactionsACL extends BaseQueryACL<
  Prisma.ReactionWhereInput,
  Prisma.ReactionUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ReactionWhereInput> {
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

  async getMutateWhere(): Promise<Prisma.ReactionWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      // For a guest, only where they can also write the count, so the two stay in step.
      ...(isGuestContext(this.ctx) ? await this.getWhereClause() : {}),
      OR: [
        { userId: this.ctx.userId },
        { message: { senderId: this.ctx.userId } },
        // As MessagesACL: whoever may delete a system message may clear its reactions too.
        { message: { msgType: 'SYSTEM' } },
      ],
    }
  }

  async canCreate(data: Prisma.ReactionUncheckedCreateInput): Promise<boolean> {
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
