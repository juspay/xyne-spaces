import { Prisma } from '@prisma/client'
import { CollectionRole } from '@xyne/shared'
import { BaseQueryACL, ACLContext } from '../base-acl'
import { CLAW_SHARE_ID, getAccessibleCollectionRootIds } from '../util/collection-access-helper'
import type { Db } from '@/database/db';

export class CollectionPermissionsACL extends BaseQueryACL<
  Prisma.CollectionPermissionWhereInput,
  Prisma.CollectionPermissionUncheckedCreateInput
> {
  constructor(ctx: ACLContext, prisma: Db) {
    super(ctx, prisma)
  }

  async getWhereClause(): Promise<Prisma.CollectionPermissionWhereInput> {
    const rootIds = await getAccessibleCollectionRootIds(this.prisma, this.ctx.userId, this.ctx.workspaceId, 'read')
    return {
      workspaceId: this.ctx.workspaceId,
      collection: { OR: [{ id: { in: rootIds } }, { rootCollectionId: { in: rootIds } }] },
    }
  }

  async getMutateWhere(): Promise<Prisma.CollectionPermissionWhereInput> {
    // Granting/revoking access is itself a write on the collection — only an editor/owner
    // may change who else can see it, not merely whoever can see the collection's content.
    // Except a viewer share Claw made for an agent's bot: whoever can see the collection could make
    // it by granting the agent, so they may also end it.
    const { userId, workspaceId } = this.ctx
    const [writable, readable] = await Promise.all([
      getAccessibleCollectionRootIds(this.prisma, userId, workspaceId, 'write'),
      getAccessibleCollectionRootIds(this.prisma, userId, workspaceId, 'read'),
    ])
    return {
      workspaceId,
      OR: [
        { collection: { OR: [{ id: { in: writable } }, { rootCollectionId: { in: writable } }] } },
        { id: { startsWith: CLAW_SHARE_ID }, role: CollectionRole.VIEWER, collectionId: { in: readable } },
      ],
    }
  }
}
