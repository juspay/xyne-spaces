import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { denyGuestWhere, isGuestContext } from './channel-access-helper'
import type { Db } from '@/database/db';

/**
 * Invitations ACL for Python Query Service
 * Controls read access to invitations based on user role
 * Only ADMIN or OWNER can see all invitations; others see only their own
 */
export class InvitationsACL extends BaseQueryACL<
  Prisma.InvitationWhereInput,
  Prisma.InvitationUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.InvitationWhereInput> {
    if (isGuestContext(this.ctx)) {
      return denyGuestWhere('id')
    }

    // Check if user is ADMIN or OWNER using ctx.role (from JWT, no DB query)
    if (this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER') {
      // ADMIN or OWNER can see all invitations in the workspace
      if (this.ctx.workspaceId) {
        return { workspaceId: this.ctx.workspaceId }
      }
      return {}
    }

    // Org admins approve invites into the org, in whichever workspace they are logged in to
    // (same as getMutateWhere).
    if (this.ctx.orgRole === 'ADMIN' || this.ctx.orgRole === 'OWNER') {
      return { workspaceId: this.ctx.workspaceId }
    }

    // Regular users can only see invitations they created or are invited to
    return {
      OR: [
        { invitedBy: this.ctx.userId },
        { email: this.ctx.userId }, // Assuming userId can be email for invited users
      ],
    }
  }

  async getMutateWhere(): Promise<Prisma.InvitationWhereInput> {
    if (isGuestContext(this.ctx)) return denyGuestWhere('id')
    if (this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER') {
      return { workspaceId: this.ctx.workspaceId }
    }
    // Org admins approve invites into the org, in whichever workspace they are logged in to.
    if (this.ctx.orgRole === 'ADMIN' || this.ctx.orgRole === 'OWNER') {
      return { workspaceId: this.ctx.workspaceId }
    }
    return { id: { in: [] } }
  }

  async canCreate(data: Prisma.InvitationUncheckedCreateInput): Promise<boolean> {
    // Guests are channel/canvas-scoped — they must never create invitations,
    // even though the invited role below would otherwise let MEMBER through.
    if (isGuestContext(this.ctx)) return false
    if (data.workspaceId !== this.ctx.workspaceId) return false
    if (this.ctx.role === 'ADMIN' || this.ctx.role === 'OWNER') return true
    return this.ctx.role === 'MEMBER' && data.role === 'MEMBER'
  }
}
