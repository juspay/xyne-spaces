import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class UserActivityEventsAcl extends BaseQueryACL<Prisma.UserActivityEventWhereInput> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.UserActivityEventWhereInput | null> {
    return {
      userId: this.ctx.userId,
    }
  }

  /** Same scope as reads. */
  async getMutateWhere(): Promise<Prisma.UserActivityEventWhereInput> {
    return { workspaceId: this.ctx.workspaceId, userId: this.ctx.userId }
  }
}
