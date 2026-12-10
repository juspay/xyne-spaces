import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class DelayedMessagesACL extends BaseQueryACL<
  Prisma.DelayedMessageWhereInput,
  Prisma.DelayedMessageUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.DelayedMessageWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.DelayedMessageWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
