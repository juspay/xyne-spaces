import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import {
  getAccessibleChannelIds,
  hasGuestChannelAccess,
  isGuestContext,
} from './channel-access-helper'
import type { Db } from '@/database/db';

export class MessagesACL extends BaseQueryACL<
  Prisma.MessageWhereInput,
  Prisma.MessageUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.MessageWhereInput> {
    if (isGuestContext(this.ctx)) {
      const channelIds = await getAccessibleChannelIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        AND: [
          {
            OR: [{ visibleTo: null }, { visibleTo: this.ctx.userId }],
          },
          {
            conversation: {
              channel: {
                workspaceId: this.ctx.workspaceId ?? '',
                id: { in: channelIds },
              },
            },
          },
        ],
      }
    }

    return {
      AND: [
        {
          OR: [
            { visibleTo: null },
            { visibleTo: this.ctx.userId },
            // A bot's own card for one person: it updates the card once the person has answered.
            { senderId: this.ctx.userId, msgType: 'BOT' },
          ],
        },
        {
          conversation: {
            channel: {
              AND: [
                { workspaceId: this.ctx.workspaceId },
                {
                  OR: [
                    { visibility: 'PUBLIC', NOT: { scopeType: { in: ['DM', 'GROUP_DM'] } } },
                    { participants: { some: { userId: this.ctx.userId } } },
                  ],
                },
              ],
            },
          },
        },
      ],
    }
  }

  async getMutateWhere(): Promise<Prisma.MessageWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      OR: [{ senderId: this.ctx.userId }, { msgType: 'SYSTEM' }],
    }
  }

  async canCreate(data: Prisma.MessageUncheckedCreateInput): Promise<boolean> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { conversationId: data.conversationId },
      select: {
        channel: {
          select: { id: true, isArchived: true, visibility: true, workspaceId: true, scopeType: true },
        },
      },
    })
    if (!conversation || !conversation.channel) return false
    if (conversation.channel.isArchived) return false
    if (conversation.channel.workspaceId !== this.ctx.workspaceId) return false
    // Same reasoning as getWhereClause: a DM/GROUP_DM's PUBLIC visibility is not trustworthy,
    // so it must never authorize a write by itself — only participation does.
    const isDm = conversation.channel.scopeType === 'DM' || conversation.channel.scopeType === 'GROUP_DM'
    if (conversation.channel.visibility === 'PUBLIC' && !isDm) return true
    const participant = await this.prisma.channelParticipant.findFirst({
      where: { channelId: conversation.channel.id, userId: this.ctx.userId },
      select: { id: true },
    })
    if (participant !== null) return true
    return hasGuestChannelAccess(this.prisma, this.ctx, conversation.channel.id)
  }
}
