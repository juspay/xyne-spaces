import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class StagePRStatusMappingsACL extends BaseQueryACL<
  Prisma.StagePRStatusMappingWhereInput,
  Prisma.StagePRStatusMappingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.StagePRStatusMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.StagePRStatusMappingWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
