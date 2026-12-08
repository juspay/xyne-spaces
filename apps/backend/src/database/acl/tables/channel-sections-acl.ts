import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ChannelSectionsACL extends BaseQueryACL<
  Prisma.ChannelSectionWhereInput,
  Prisma.ChannelSectionUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ChannelSectionWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ChannelSectionWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
