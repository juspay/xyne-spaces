import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ConversationLabelMappingsACL extends BaseQueryACL<
  Prisma.ConversationLabelMappingWhereInput,
  Prisma.ConversationLabelMappingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ConversationLabelMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ConversationLabelMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
