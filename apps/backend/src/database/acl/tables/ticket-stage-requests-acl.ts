import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class TicketStageRequestsACL extends BaseQueryACL<
  Prisma.TicketStageRequestWhereInput,
  Prisma.TicketStageRequestUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketStageRequestWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.TicketStageRequestWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
