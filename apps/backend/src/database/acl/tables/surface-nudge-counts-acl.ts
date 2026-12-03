import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class SurfaceNudgeCountsACL extends BaseQueryACL<
  Prisma.SurfaceNudgeCountWhereInput,
  Prisma.SurfaceNudgeCountUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  // No table-specific read rule; the extension applies the workspace default.
  async getWhereClause(): Promise<Prisma.SurfaceNudgeCountWhereInput | null> {
    return null
  }

  async getMutateWhere(): Promise<Prisma.SurfaceNudgeCountWhereInput> {
    return { workspaceId: this.ctx.workspaceId }
  }

  async canCreate(data: Prisma.SurfaceNudgeCountUncheckedCreateInput): Promise<boolean> {
    return data.workspaceId === this.ctx.workspaceId
  }
}
