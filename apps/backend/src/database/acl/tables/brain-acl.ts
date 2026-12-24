import { Prisma } from '@prisma/client'
import { BaseQueryACL, ACLContext } from '../base-acl'
import type { Db } from '@/database/db';

/**
 * A brain's inbox belongs to one person: they see and change only their own items. The brain jobs
 * (no request context) write it for the workspace (brain-ingest-flow.md, step B).
 */
export class BrainInboxItemsACL extends BaseQueryACL<
  Prisma.BrainInboxItemWhereInput,
  Prisma.BrainInboxItemUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.BrainInboxItemWhereInput> {
    return { workspaceId: this.ctx.workspaceId, ownerUserId: this.ctx.userId }
  }

  async getMutateWhere(): Promise<Prisma.BrainInboxItemWhereInput> {
    return { workspaceId: this.ctx.workspaceId, ownerUserId: this.ctx.userId }
  }

  async canCreate(data: Prisma.BrainInboxItemUncheckedCreateInput): Promise<boolean> {
    return data.ownerUserId === this.ctx.userId && data.workspaceId === this.ctx.workspaceId
  }
}

/**
 * A brain's page index belongs to one person: they see and write only their own rows (saving a page fills
 * its row, brainPageRow.ts). The brain indexer (no request context) writes it for the workspace.
 */
export class BrainPagesACL extends BaseQueryACL<
  Prisma.BrainPageWhereInput,
  Prisma.BrainPageUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.BrainPageWhereInput> {
    return { workspaceId: this.ctx.workspaceId, ownerUserId: this.ctx.userId }
  }

  async getMutateWhere(): Promise<Prisma.BrainPageWhereInput> {
    return { workspaceId: this.ctx.workspaceId, ownerUserId: this.ctx.userId }
  }

  async canCreate(data: Prisma.BrainPageUncheckedCreateInput): Promise<boolean> {
    return data.ownerUserId === this.ctx.userId && data.workspaceId === this.ctx.workspaceId
  }
}
