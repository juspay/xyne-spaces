import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import { CollectionRole, Schema } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, type TableSchema } from '../core/types';
import { resolveCollectionPermissionRole } from '../core/collection-role';
import { assertWorkspaceMatch } from '../core/workspace-match';
import { zql } from '../../queries';
import { getUserInWorkspaceOrThrow } from './users-acl';
import { getUserGroupInWorkspaceOrThrow } from './user-groups-acl';

export class CollectionPermissionsACL extends BaseACL<'collection_permissions'> {
  async canInsert(args: InsertValue<TableSchema<'collection_permissions'>>, tx: Transaction<Schema>): Promise<void> {
    assertWorkspaceMatch(this.ctx, args.workspaceId as string, 'collection_permissions');
    // Queries join these rows by id with no workspace filter, so each id must be in this workspace.
    if (args.userId) await getUserInWorkspaceOrThrow(args.userId, this.ctx.workspaceId, tx);
    if (args.userGroupId) await getUserGroupInWorkspaceOrThrow(args.userGroupId, this.ctx.workspaceId, tx);
    if (args.channelId) {
      const channel = await tx.run(zql.channels.where('id', args.channelId).where('workspaceId', this.ctx.workspaceId).one());
      if (!channel) {
        throw new MutationACLError('Collection permission insert failed: channel not found in this workspace', 'collection_permissions');
      }
    }
  }

  async canUpdate(args: UpdateValue<TableSchema<'collection_permissions'>>, tx: Transaction<Schema>): Promise<void> {
    const row = await tx.run(zql.collection_permissions.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Collection permission update failed: permission does not exist', 'collection_permissions');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'collection_permissions');
  }

  async canDelete(args: DeleteID<TableSchema<'collection_permissions'>>, tx: Transaction<Schema>): Promise<void> {
    const row = await tx.run(zql.collection_permissions.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Collection permission delete failed: permission does not exist', 'collection_permissions');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'collection_permissions');
    // Only an owner of the permission's own collection may remove it.
    const collection = await tx.run(zql.collections.where('id', row.collectionId).one());
    if (
      collection?.ownerId !== this.ctx.userID &&
      (await resolveCollectionPermissionRole(tx, row.collectionId, this.ctx.userID)) !== CollectionRole.OWNER
    ) {
      throw new MutationACLError('Collection permission delete failed: only an owner can revoke permissions', 'collection_permissions');
    }
  }

  async canUpsert(_args: UpsertValue<TableSchema<'collection_permissions'>>, _tx: Transaction<Schema>): Promise<void> {
    throw new MutationACLError('Collection permission upsert failed: use insert or update separately', 'collection_permissions');
  }
}
