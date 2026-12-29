import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';
import { resolveOrgId } from './app-scope-helper'

/**
 * Workspace Organizations ACL for Python Query Service
 * Controls read access to workspace_organizations
 * Uses ctx.orgRole for fast role checks (no DB query needed)
 */
export class WorkspaceOrganizationsACL extends BaseQueryACL<
  Prisma.WorkspaceOrganizationWhereInput,
  Prisma.WorkspaceOrganizationUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.WorkspaceOrganizationWhereInput> {
    // An org admin sees every workspace of their own org, not every org's. With the org
    // unresolved it narrows to the caller's workspace below rather than widening.
    if (this.ctx.orgRole === 'ADMIN' || this.ctx.orgRole === 'OWNER') {
      const orgId = await resolveOrgId(this.prisma, this.ctx.workspaceId)
      if (orgId) return { orgId }
    }
    if (this.ctx.workspaceId) {
      return { workspaceId: this.ctx.workspaceId }
    }

    return {}
  }

  async getMutateWhere(): Promise<Prisma.WorkspaceOrganizationWhereInput> {
    if (this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER') {
      return { workspaceId: this.ctx.workspaceId }
    }
    return { workspaceId: this.ctx.workspaceId, id: { in: [] } }
  }

}
