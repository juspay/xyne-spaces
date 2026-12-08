import type { InsertValue, Transaction, UpdateValue } from '@rocicorp/zero';
import { CANVAS_COMMENT_ROLES, Schema } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, TableSchema } from '../core/types';
import { assertConnectMutateAllowed } from '../core/connect-mutation-reach';
import { zql } from '../../queries';

export class CanvasCommentsACL extends BaseACL<'canvas_comments'> {
  private async canCommentOnCanvas(canvasId: string, tx: Transaction<Schema>): Promise<boolean> {
    const canvas = await tx.run(zql.canvases.where('id', canvasId).one());
    if (!canvas) {
      throw new MutationACLError('Canvas comment failed: canvas not found', 'canvas_comments');
    }
    // Slack Connect: connectId present → connect_group reach; else legacy workspaceId match.
    await assertConnectMutateAllowed(this.ctx, tx, canvas, 'canvas_comments');

    if (canvas.createdBy === this.ctx.userID) return true;

    const participant = await tx.run(
      zql.canvas_participants
        .where('workspaceId', this.ctx.workspaceId)
        .where('canvasId', canvasId)
        .where('role', 'IN', CANVAS_COMMENT_ROLES) // commenters may comment; content edits are checked elsewhere
        .where(({ or, cmp, exists: ex }: any) =>
          or(
            cmp('userId', this.ctx.userID),
            ex('userGroup', (ug: any) =>
              ug.whereExists('userGroupMappings', (m: any) => m.where('userId', this.ctx.userID)),
            ),
            ex('channel', (ch: any) =>
              ch.whereExists('participants', (cp: any) => cp.where('userId', this.ctx.userID)),
            ),
          ),
        )
        .one(),
    );

    return Boolean(participant);
  }

  async canInsert(args: InsertValue<TableSchema<'canvas_comments'>>, tx: Transaction<Schema>): Promise<void> {
    // Slack Connect: connectId present → connect_group reach; else legacy workspaceId match.
    await assertConnectMutateAllowed(
      this.ctx,
      tx,
      { connectId: args.canvasConnectId as string | undefined, workspaceId: args.workspaceId as string },
      'canvas_comments',
    );

    const thread = await tx.run(zql.canvas_comment_threads.where('id', args.threadId).one());
    if (!thread || thread.canvasId !== args.canvasId) {
      throw new MutationACLError('Canvas comment insert failed: thread not found', 'canvas_comments');
    }

    if (!(await this.canCommentOnCanvas(args.canvasId, tx))) {
      throw new MutationACLError('Canvas comment insert failed: comment access required', 'canvas_comments');
    }
  }

  async canUpdate(args: UpdateValue<TableSchema<'canvas_comments'>>, tx: Transaction<Schema>): Promise<void> {
    const comment = await tx.run(zql.canvas_comments.where('id', args.id).one());

    if (!comment) {
      throw new MutationACLError('Canvas comment update failed: comment not found', 'canvas_comments');
    }
    // Slack Connect: connectId present → connect_group reach; else legacy workspaceId match.
    await assertConnectMutateAllowed(this.ctx, tx, { connectId: comment.canvasConnectId, workspaceId: comment.workspaceId }, 'canvas_comments');

    if (comment.createdBy !== this.ctx.userID) {
      throw new MutationACLError('Canvas comment update failed: only the author can edit this comment', 'canvas_comments');
    }
  }
}
