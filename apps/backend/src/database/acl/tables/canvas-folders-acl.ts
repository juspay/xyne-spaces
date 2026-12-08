import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class CanvasFoldersACL extends BaseQueryACL<
  Prisma.CanvasFolderWhereInput,
  Prisma.CanvasFolderUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.CanvasFolderWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.CanvasFolderWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
