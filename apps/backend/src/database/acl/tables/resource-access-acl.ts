import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ResourceAccessACL extends BaseQueryACL<
  Prisma.ResourceAccessWhereInput,
  Prisma.ResourceAccessUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ResourceAccessWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ResourceAccessWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
