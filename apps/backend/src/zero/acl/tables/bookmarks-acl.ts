import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import {
  MutationACLError,
  type TableSchema,
} from '../core/types';
import { BookmarkEntityType, ChannelScopeType, Schema } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { zql } from '../../queries';
import { hasChannelMutationAccess } from '../core/guest-access';

export class BookmarksACL extends BaseACL<'bookmarks'> {

  // Same access as reading the message: a public channel, or one the caller is in.
  private async verifyMessageAccess(messageId: string, tx: Transaction<Schema>): Promise<void> {
    const message = await tx.run(zql.messages.where('messageId', messageId).one());
    const conversation = message
      ? await tx.run(zql.conversations.where('conversationId', message.conversationId).related('channel').one())
      : undefined;
    const channel = conversation?.channel;
    const isDm = channel?.scopeType === ChannelScopeType.DM || channel?.scopeType === ChannelScopeType.GROUP_DM;
    if (
      !message ||
      !channel ||
      (message.visibleTo && message.visibleTo !== this.ctx.userID) ||
      !(await hasChannelMutationAccess(this.ctx, tx, channel.id, { allowPublicForNonGuests: !isDm }))
    ) {
      throw new MutationACLError('Bookmark insert failed: message not found', 'bookmarks');
    }
  }

  async canInsert(args: InsertValue<TableSchema<'bookmarks'>>, tx: Transaction<Schema>): Promise<void> {
    if (args.userId !== this.ctx.userID) {
      throw new MutationACLError('Bookmark insert failed: you can only create bookmarks for yourself', 'bookmarks');
    }
    if (args.entityType === BookmarkEntityType.MESSAGE) await this.verifyMessageAccess(args.entityId, tx);
  }

  async canUpdate(args: UpdateValue<TableSchema<'bookmarks'>>, tx: Transaction<Schema>): Promise<void> {
    // Verify the bookmark exists and belongs to the current user
    const bookmark = await tx.run(zql.bookmarks
      .where('id', args.id)
      .one());

    if (!bookmark) {
      throw new MutationACLError('Bookmark update failed: bookmark does not exist', 'bookmarks');
    }

    if (bookmark.userId !== this.ctx.userID) {
      throw new MutationACLError('Bookmark update failed: you can only modify your own bookmarks', 'bookmarks');
    }
  }

  async canDelete(args: DeleteID<TableSchema<'bookmarks'>>, tx: Transaction<Schema>): Promise<void> {
    const bookmark = await tx.run(zql.bookmarks
      .where('id', args.id)
      .one());

    if (!bookmark) {
      throw new MutationACLError('Bookmark delete failed: bookmark does not exist', 'bookmarks');
    }

    if (bookmark.userId !== this.ctx.userID) {
      throw new MutationACLError('Bookmark delete failed: you can only delete your own bookmarks', 'bookmarks');
    }
  }

  async canUpsert(_args: UpsertValue<TableSchema<'bookmarks'>>, _tx: Transaction<Schema>): Promise<void> {
    throw new MutationACLError('Bookmark upsert failed: use insert or update operations separately', 'bookmarks');
  }
}
