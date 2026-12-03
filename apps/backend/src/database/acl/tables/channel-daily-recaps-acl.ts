import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ChannelDailyRecapsACL extends BaseQueryACL<
  Prisma.ChannelDailyRecapWhereInput,
  Prisma.ChannelDailyRecapUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ChannelDailyRecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ChannelDailyRecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
