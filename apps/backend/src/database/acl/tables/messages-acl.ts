import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import {
  getAccessibleChannelIds,
  hasGuestChannelAccess,
  isGuestContext,
} from './channel-access-helper'
import type { Db } from '@/database/db';
import { subjectConversationIds } from '../app-principal'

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

    const channelClause: Prisma.MessageWhereInput = {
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
    }
    // A system app also reads the conversation its run is about (a call's thread, a Meet conversation).
    const subjectIds = await subjectConversationIds(this.prisma, this.ctx)

    return {
      AND: [
        {
          OR: [{ visibleTo: null }, { visibleTo: this.ctx.userId }],
        },
        subjectIds.length > 0
          ? { OR: [channelClause, { workspaceId: this.ctx.workspaceId, conversationId: { in: subjectIds } }] }
          : channelClause,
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
    // A system app posts in the conversation its run is about, as itself only.
    if (data.senderId === this.ctx.userId) {
      const subjectIds = await subjectConversationIds(this.prisma, this.ctx)
      if (subjectIds.includes(data.conversationId)) return true
    }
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
