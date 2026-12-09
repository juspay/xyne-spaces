import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { appVisibilityWhere, isXyneAppsAdmin, resolveOrgId } from './app-scope-helper'
import type { Db } from '@/database/db';

export class AppsACL extends BaseQueryACL<
  Prisma.AppsWhereInput,
  Prisma.AppsUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  /**
   * Apps are org-owned (`orgId` + `scope: 'ORG'`) but carry the creating workspace's id, so
   * workspace scope would hide an org app from every workspace except the one that made it —
   * which is what made a cross-workspace install 404. Reads resolve at org scope instead, plus
   * GLOBAL apps, which are installable from anywhere.
   */
  async getWhereClause(): Promise<Prisma.AppsWhereInput> {
    return appVisibilityWhere(this.prisma, this.ctx.workspaceId)
  }

  /**
   * Writes stay with the creator, but follow them across the org: the app template is edited from
   * wherever its creator is, not only from the workspace the row was stamped with. An XYNE-APPS
   * admin manages every app of their org (promote to GLOBAL, for one), creator or not.
   */
  async getMutateWhere(): Promise<Prisma.AppsWhereInput> {
    const [orgId, isAdmin] = await Promise.all([
      resolveOrgId(this.prisma, this.ctx.workspaceId),
      isXyneAppsAdmin(this.prisma, this.ctx.userId),
    ])
    const creator = isAdmin ? {} : { createdBy: this.ctx.userId }
    if (!orgId) return { workspaceId: this.ctx.workspaceId, ...creator }
    return { orgId, ...creator }
  }

  async canCreate(_data: Prisma.AppsUncheckedCreateInput): Promise<boolean> {
    return true
  }
}
