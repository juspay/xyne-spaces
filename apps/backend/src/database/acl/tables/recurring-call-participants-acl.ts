import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class RecurringCallParticipantsACL extends BaseQueryACL<
  Prisma.RecurringCallParticipantWhereInput,
  Prisma.RecurringCallParticipantUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.RecurringCallParticipantWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.RecurringCallParticipantWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
