import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { getAccessibleChannelIds, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';
import { SystemScope, subjectCall } from '../app-principal'

export class CallParticipantsACL extends BaseQueryACL<
  Prisma.CallParticipantWhereInput,
  Prisma.CallParticipantUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.CallParticipantWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      const channelIds = await getAccessibleChannelIds(this.prisma, this.ctx.userId, this.ctx)

      return {
        call: {
          channel: {
            workspaceId: this.ctx.workspaceId ?? '',
            id: { in: channelIds },
          },
        },
      }
    }

    // A system app running for a call reads who was on it (to share the call's canvases).
    const subject = subjectCall(this.ctx, SystemScope.CALL_ARTIFACTS)
    return {
      AND: [
        {
          call: {
            OR: [
              ...(subject ? [{ externalId: subject }] : []),
              { createdByUserId: this.ctx.userId },
              { participants: { some: { userId: this.ctx.userId } } },
              {
                channel: {
                  visibility: 'PUBLIC',
                  participants: { some: { userId: this.ctx.userId } },
                },
              },
            ],
          },
        },
        { call: { channel: { workspaceId: this.ctx.workspaceId } } },
      ],
    }
  }

  async getMutateWhere(): Promise<Prisma.CallParticipantWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

  async canCreate(data: Prisma.CallParticipantUncheckedCreateInput): Promise<boolean> {
    if (data.workspaceId !== this.ctx.workspaceId) return false
    const call = await this.prisma.call.findFirst({
      where: { id: data.callId },
      select: { channelId: true, workspaceId: true, createdByUserId: true },
    })
    if (!call) return false
    if (call.channelId) {
      const channel = await this.prisma.channel.findFirst({
        where: { id: call.channelId, workspaceId: this.ctx.workspaceId, isArchived: false },
        select: { id: true },
      })
      if (!channel) return false
    }

    const isCreator = call.createdByUserId === this.ctx.userId
    const isSelf = data.userId === this.ctx.userId
    if (isGuestContext(this.ctx)) {
      // A guest joins calls, and rings people when starting one, but does not invite to others' calls.
      if (!isSelf && !isCreator) return false
    } else if (call.workspaceId === this.ctx.workspaceId) {
      // Anyone on the call may invite others, as in the Zero ACL. Channel membership is not needed:
      // they may have joined by link or invite.
      if (isCreator) return true
      if (!isSelf) {
        const onCall = await this.prisma.callParticipant.findFirst({
          where: { callId: data.callId, userId: this.ctx.userId },
          select: { id: true },
        })
        if (onCall) return true
      }
    }

    if (!call.channelId) return false
    const participant = await this.prisma.channelParticipant.findFirst({
      where: { channelId: call.channelId, userId: this.ctx.userId },
      select: { id: true },
    })
    return participant !== null
  }
}
