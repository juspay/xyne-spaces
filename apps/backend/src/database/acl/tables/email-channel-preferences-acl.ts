import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class EmailChannelPreferencesACL extends BaseQueryACL<
  Prisma.EmailChannelPreferenceWhereInput,
  Prisma.EmailChannelPreferenceUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.EmailChannelPreferenceWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }

  async getMutateWhere(): Promise<Prisma.EmailChannelPreferenceWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
    }
  }
}
