import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

/**
 * ACL for Saved Views (parent config rows).
 *
 * A user may read a Saved View if, within their own workspace, they own it OR
 * it is shared PUBLIC. The row carries its own denormalized workspaceId, which
 * enforces the workspace boundary directly and keeps PUBLIC views from other
 * workspaces from being read cross-tenant.
 */
export class SavedUserConfigurationsACL extends BaseQueryACL<
  Prisma.SavedUserConfigurationWhereInput,
  Prisma.SavedUserConfigurationUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.SavedUserConfigurationWhereInput> {
    // Fail closed: without a workspace we only ever expose the caller's own views.
    if (!this.ctx.workspaceId) {
      return { userId: this.ctx.userId }
    }

    // Channel grants store the channelId in view_access.entityId, so a member of
    // that channel may read the shared view.
    const channelIds = await this.getMemberChannelIds()

    return {
      // Hard workspace boundary: the row carries its own denormalized workspaceId.
      workspaceId: this.ctx.workspaceId,
      // Within the workspace: your own views, PUBLIC views, views shared directly
      // with you, and views shared with a channel you belong to.
      OR: [
        { userId: this.ctx.userId },
        { visibility: 'PUBLIC' },
        { viewAccess: { some: { entityType: 'USER', entityId: this.ctx.userId } } },
        ...(channelIds.length
          ? [
              {
                viewAccess: {
                  some: { entityType: 'CHANNEL', entityId: { in: channelIds } },
                },
              },
            ]
          : []),
      ],
    }
  }

  private async getMemberChannelIds(): Promise<string[]> {
    const memberships = await this.prisma.channelParticipant.findMany({
      where: { userId: this.ctx.userId },
      select: { channelId: true },
    })
    return memberships.map(m => m.channelId)
  }

  async getMutateWhere(): Promise<Prisma.SavedUserConfigurationWhereInput> {
    return {
      workspaceId: this.ctx.workspaceId,
      userId: this.ctx.userId,
    }
  }

  async canCreate(data: Prisma.SavedUserConfigurationUncheckedCreateInput): Promise<boolean> {
    if (data.userId !== this.ctx.userId) return false
    if (data.workspaceId !== this.ctx.workspaceId) return false
    if (data.visibility === 'PUBLIC') {
      return this.canMakePublicView(data.contextId)
    }
    return true
  }

  private async canMakePublicView(boardId: string): Promise<boolean> {
    const board = await this.prisma.board.findFirst({
      where: { id: boardId },
      select: { createdBy: true, projectId: true },
    })
    if (!board) return false
    if (board.createdBy === this.ctx.userId) return true

    const project = await this.prisma.project.findFirst({
      where: { id: board.projectId },
      select: { id: true, createdBy: true },
    })
    if (!project) return false
    if (project.createdBy === this.ctx.userId) return true

    // channel.projectId is decoupled — the former "channel admin in this project"
    // fallback is removed; only the board creator or project creator may publish.
    return false
  }
}
