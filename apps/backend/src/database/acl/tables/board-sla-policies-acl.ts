import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class BoardSlaPoliciesACL extends BaseQueryACL<
  Prisma.BoardSlaPolicyWhereInput,
  Prisma.BoardSlaPolicyUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.BoardSlaPolicyWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.BoardSlaPolicyWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
