import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ChannelRecapsACL extends BaseQueryACL<
  Prisma.ChannelRecapWhereInput,
  Prisma.ChannelRecapUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ChannelRecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ChannelRecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
