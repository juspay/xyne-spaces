import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { hasResourceAdminAccess } from '../admin-access'
import { denyGuestWhere, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

export class UserExpertiseMappingsACL extends BaseQueryACL<
  Prisma.UserExpertiseMappingWhereInput,
  Prisma.UserExpertiseMappingUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.UserExpertiseMappingWhereInput> {
    const ctx = this.ctx
    if (isGuestContext(ctx)) {
      return denyGuestWhere('id')
    }

    return {
      userGroup: { workspaceId: this.ctx.workspaceId },
    }
  }

  async getMutateWhere(): Promise<Prisma.UserExpertiseMappingWhereInput> {
    const workspaceId = this.ctx.workspaceId
    if (await hasResourceAdminAccess(this.prisma, this.ctx.userId, 'USER-GROUPS')) {
      return { workspaceId, userGroup: { workspaceId } }
    }
    // A workspace admin clears the group rows of a user who has been deactivated.
    const isWorkspaceAdmin = this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER'
    return {
      workspaceId,
      OR: [
        {
          userGroup: {
            workspaceId,
            userGroupMappings: { some: { userId: this.ctx.userId } },
          },
        },
        ...(isWorkspaceAdmin ? [{ user: { status: 'INACTIVE', workspaceId } }] : []),
      ],
    }
  }

  async canCreate(data: Prisma.UserExpertiseMappingUncheckedCreateInput): Promise<boolean> {
    if (data.workspaceId !== this.ctx.workspaceId) return false
    const userGroup = await this.prisma.userGroup.findFirst({
      where: { id: data.userGroupId, workspaceId: this.ctx.workspaceId },
      select: { id: true },
    })
    if (!userGroup) return false
    if (await hasResourceAdminAccess(this.prisma, this.ctx.userId, 'USER-GROUPS')) return true
    const membership = await this.prisma.userGroupMapping.findFirst({
      where: { userGroupId: data.userGroupId, userId: this.ctx.userId },
      select: { id: true },
    })
    return membership !== null
  }
}
