import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import {
  CanvasVisibility,
  SDLC_FOLDER_FLAT_RELATION,
  SDLC_HUB_ITEM_FLAT_RELATION,
  SDLC_HUB_ITEM_RELATION,
  SDLC_MEMBERSHIP_RELATION,
  SDLC_RELEASE_CONFIG_RELATION,
  SDLC_STRUCTURAL_RELATIONS,
  SDLC_TRACK_MEMBERSHIP_RELATION,
  OrgRole,
  WorkspaceRole,
  type Schema,
} from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, type TableSchema } from '../core/types';
import { assertWorkspaceMatch } from '../core/workspace-match';
import { zql } from '../../queries';

export class SdlcEntityLinksACL extends BaseACL<'sdlc_entity_links'> {
  async canInsert(
    args: InsertValue<TableSchema<'sdlc_entity_links'>>,
    tx: Transaction<Schema>,
  ): Promise<void> {
    assertWorkspaceMatch(this.ctx, args.workspaceId, 'sdlc_entity_links');
    // The edge's only scope. Every reader filters on it, so an unscoped row is
    // written and then invisible to everyone.
    if (!args.channelId) {
      throw new MutationACLError('SDLC entity links require a hub', 'sdlc_entity_links');
    }
    // Folder roll-up edges only copy targets of edges already saved, and a client cannot send this
    // relation. Their item may be deleted since, which must not block moving its folder.
    if (args.relationType !== SDLC_FOLDER_FLAT_RELATION) {
      await this.assertTargetInWorkspace(args.targetType, args.targetId, tx);
      if (args.targetType === 'CANVAS') await this.assertCanvasAccess(args.targetId, args.channelId, tx);
    }
    // Repository membership is structure, not content: only the hub endpoints write it.
    if (args.relationType === SDLC_MEMBERSHIP_RELATION) {
      throw new MutationACLError(
        'Add a repository to a space through the SDLC space API',
        'sdlc_entity_links',
      );
    }
    if (
      args.relationType === SDLC_HUB_ITEM_RELATION ||
      args.relationType === SDLC_HUB_ITEM_FLAT_RELATION
    ) {
      throw new MutationACLError(
        'Wiki and Hub Knowledge placement is written by the server',
        'sdlc_entity_links',
      );
    }
    // A release config is written by project.saveReleaseBoardConfig, which checks
    // release-manage access; the writer must also be in that hub, or a workspace admin.
    if (args.relationType === SDLC_RELEASE_CONFIG_RELATION) {
      await this.assertHubMemberOrAdmin(args.channelId, tx);
      return;
    }
    // Track membership is structure too, but sdlc.createTrack writes it through this
    // path, so it is gated rather than refused: the writer must be in that hub.
    if (args.relationType === SDLC_TRACK_MEMBERSHIP_RELATION) {
      const participant = await tx.run(
        zql.channel_participants
          .where('channelId', args.channelId)
          .where('userId', this.ctx.userID)
          .one(),
      );
      if (!participant) {
        throw new MutationACLError('Hub membership required', 'sdlc_entity_links');
      }
    }
  }

  async canUpdate(
    _args: UpdateValue<TableSchema<'sdlc_entity_links'>>,
    _tx: Transaction<Schema>,
  ): Promise<void> {
    throw new MutationACLError('SDLC entity links cannot be updated', 'sdlc_entity_links');
  }

  async canDelete(
    args: DeleteID<TableSchema<'sdlc_entity_links'>>,
    tx: Transaction<Schema>,
  ): Promise<void> {
    const row = await tx.run(zql.sdlc_entity_links.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('SDLC entity link does not exist', 'sdlc_entity_links');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'sdlc_entity_links');
    // A release config is re-pointed or removed with its main release board, by a
    // member of the hub that owns it or a workspace admin. The link API still refuses
    // it as structural.
    if (row.relationType === SDLC_RELEASE_CONFIG_RELATION) {
      await this.assertHubMemberOrAdmin(row.channelId ?? '', tx);
      return;
    }
    // Folder edges follow an item whenever it is moved or unfiled, and those
    // mutators are what delete them. The link API still refuses them as structural.
    if (
      row.relationType !== SDLC_FOLDER_FLAT_RELATION &&
      (SDLC_STRUCTURAL_RELATIONS as readonly string[]).includes(row.relationType)
    ) {
      throw new MutationACLError(
        'Structural SDLC edges are not deleted through the link API',
        'sdlc_entity_links',
      );
    }
  }

  async canUpsert(
    _args: UpsertValue<TableSchema<'sdlc_entity_links'>>,
    _tx: Transaction<Schema>,
  ): Promise<void> {
    throw new MutationACLError('SDLC entity links cannot be upserted', 'sdlc_entity_links');
  }

  // Type and id both come from the client, and readers join by id without looking at the type. So the
  // id must exist in its own type's table, in this workspace, and an unlisted type is refused.
  private async assertTargetInWorkspace(targetType: string, targetId: string, tx: Transaction<Schema>): Promise<void> {
    const workspaceId = this.ctx.workspaceId;
    let target: unknown;
    switch (targetType) {
      case 'CANVAS':
        target = await tx.run(zql.canvases.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'TICKET':
        target = await tx.run(zql.tickets.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'CHANNEL':
        target = await tx.run(zql.channels.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'CONVERSATION':
        target = await tx.run(zql.conversations.where('conversationId', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'CALL':
        target = await tx.run(zql.calls.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'FOLDER':
        target = await tx.run(zql.sdlc_folders.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'TRACK':
        target = await tx.run(zql.sdlc_tracks.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'LINK':
        target = await tx.run(zql.links.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'ATTACHMENT':
        target = await tx.run(zql.message_attachments.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      case 'BOARD':
        target = await tx.run(zql.boards.where('id', targetId).where('workspaceId', workspaceId).one());
        break;
      default:
        throw new MutationACLError(`SDLC entity link target type ${targetType} is not supported`, 'sdlc_entity_links');
    }
    if (!target) {
      throw new MutationACLError('SDLC entity link target not found in this workspace', 'sdlc_entity_links');
    }
  }

  // One of this hub's canvases, or one the caller can open: same rule as the getCanvas query.
  private async assertCanvasAccess(canvasId: string, hubChannelId: string, tx: Transaction<Schema>): Promise<void> {
    const userId = this.ctx.userID;
    const canvas = await tx.run(
      zql.canvases
        .where('id', canvasId)
        .where(({ or, cmp, exists }) =>
          or(
            cmp('channelId', hubChannelId),
            cmp('createdBy', userId),
            ...(this.ctx.role === WorkspaceRole.GUEST ? [] : [cmp('visibility', CanvasVisibility.PUBLIC)]),
            exists('participants', participant =>
              participant.where(({ or, cmp, exists }) =>
                or(
                  cmp('userId', userId),
                  exists('userGroup', group =>
                    group.whereExists('userGroupMappings', mapping => mapping.where('userId', userId)),
                  ),
                  exists('channel', channel =>
                    channel.whereExists('participants', member => member.where('userId', userId)),
                  ),
                ),
              ),
            ),
          ),
        )
        .one(),
    );
    if (!canvas) {
      throw new MutationACLError('SDLC entity link target not found in this workspace', 'sdlc_entity_links');
    }
  }

  private async assertHubMemberOrAdmin(channelId: string, tx: Transaction<Schema>): Promise<void> {
    const isAdmin =
      this.ctx.role === WorkspaceRole.ADMIN ||
      this.ctx.role === WorkspaceRole.OWNER ||
      this.ctx.orgRole === OrgRole.ADMIN ||
      this.ctx.orgRole === OrgRole.OWNER;
    if (isAdmin) return;
    const participant = await tx.run(
      zql.channel_participants.where('channelId', channelId).where('userId', this.ctx.userID).one(),
    );
    if (!participant) {
      throw new MutationACLError('Hub membership required', 'sdlc_entity_links');
    }
  }
}
