import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

export class NotificationPreferencesACL extends BaseQueryACL<
  Prisma.NotificationPreferenceWhereInput,
  Prisma.NotificationPreferenceUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.NotificationPreferenceWhereInput | null> {
    return {
      userId: this.ctx.userId,
    }
  }

  async getMutateWhere(): Promise<Prisma.NotificationPreferenceWhereInput> {
    return { workspaceId: this.ctx.workspaceId, userId: this.ctx.userId }
  }

  async canCreate(data: Prisma.NotificationPreferenceUncheckedCreateInput): Promise<boolean> {
    return data.userId === this.ctx.userId
  }
}
