import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ConversationLabelsACL extends BaseQueryACL<
  Prisma.ConversationLabelWhereInput,
  Prisma.ConversationLabelUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ConversationLabelWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ConversationLabelWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
