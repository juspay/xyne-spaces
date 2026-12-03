import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class EmailSignaturesACL extends BaseQueryACL<
  Prisma.EmailSignatureWhereInput,
  Prisma.EmailSignatureUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.EmailSignatureWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.EmailSignatureWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
