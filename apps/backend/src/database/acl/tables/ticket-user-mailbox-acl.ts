import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class TicketUserMailboxACL extends BaseQueryACL<
  Prisma.TicketUserMailboxWhereInput,
  Prisma.TicketUserMailboxUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.TicketUserMailboxWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.TicketUserMailboxWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
