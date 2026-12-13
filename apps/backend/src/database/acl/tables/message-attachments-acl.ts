import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { getGuestAccessibleChannelIds, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class MessageAttachmentsACL extends BaseQueryACL<
  Prisma.MessageAttachmentWhereInput,
  Prisma.MessageAttachmentUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.MessageAttachmentWhereInput> {
    if (isGuestContext(this.ctx)) {
      const channelIds = await getGuestAccessibleChannelIds(this.prisma, this.ctx.workspaceId, this.ctx.userId)

      return {
        workspaceId: this.ctx.workspaceId,
        conversation: { channelId: { in: channelIds } },
      }
    }

    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.MessageAttachmentWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

  async canCreate(data: Prisma.MessageAttachmentUncheckedCreateInput): Promise<boolean> {
    return data.workspaceId === this.ctx.workspaceId
  }
}
