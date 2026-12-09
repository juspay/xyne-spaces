import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ActivitiesACL extends BaseQueryACL<
  Prisma.ActivityWhereInput,
  Prisma.ActivityUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ActivityWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      userId: this.ctx.userId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ActivityWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      userId: this.ctx.userId,
    }
  }

  async canCreate(_data: Prisma.ActivityUncheckedCreateInput): Promise<boolean> {
    return true
  }
}
