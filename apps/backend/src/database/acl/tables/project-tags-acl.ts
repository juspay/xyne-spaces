import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class ProjectTagsACL extends BaseQueryACL<
  Prisma.ProjectTagWhereInput,
  Prisma.ProjectTagUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.ProjectTagWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.ProjectTagWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
