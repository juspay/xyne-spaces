import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class RecapsACL extends BaseQueryACL<
  Prisma.RecapWhereInput,
  Prisma.RecapUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.RecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.RecapWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
