import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { getAccessibleChannelIds, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';
import { subjectConversationIds } from '../app-principal'

export class ConversationsACL extends BaseQueryACL<
  Prisma.ConversationWhereInput,
  Prisma.ConversationUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ConversationWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const channelIds = await getAccessibleChannelIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        channel: {
          workspaceId: this.ctx.workspaceId ?? '',
          id: { in: channelIds },
        },
      }
    }

    const channelClause: Prisma.ConversationWhereInput = {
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
    }
    // A system app also reads the conversation its run is about (a call's thread, a Meet conversation).
    const subjectIds = await subjectConversationIds(this.prisma, this.ctx)
    if (subjectIds.length === 0) return channelClause
    return { OR: [channelClause, { workspaceId: this.ctx.workspaceId, conversationId: { in: subjectIds } }] }
  }

  async getMutateWhere(): Promise<Prisma.ConversationWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

  async canCreate(data: Prisma.ConversationUncheckedCreateInput): Promise<boolean> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: data.channelId, workspaceId: this.ctx.workspaceId },
      select: { isArchived: true, visibility: true },
    })
    if (!channel) return false
    if (channel.isArchived) return false
    if (channel.visibility === 'PUBLIC') return true
    const participant = await this.prisma.channelParticipant.findFirst({
      where: { channelId: data.channelId, userId: this.ctx.userId },
      select: { id: true },
    })
    return participant !== null
  }
}
