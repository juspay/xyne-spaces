import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class TicketTagMappingsACL extends BaseQueryACL<
  Prisma.TicketTagMappingWhereInput,
  Prisma.TicketTagMappingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketTagMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.TicketTagMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
