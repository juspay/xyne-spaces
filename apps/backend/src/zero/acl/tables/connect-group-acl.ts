import type { InsertValue, Transaction } from '@rocicorp/zero';
import { Schema } from '@xyne/shared';
import { zql } from '../../queries';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, type TableSchema } from '../core/types';

/**
 * Slack Connect — `connect_group` is written exactly once per channel/canvas, from *inside* the
 * canvas/channel create mutators (`tx.mutate.connect_group.insert`). Because every nested mutate
 * goes through this ACL, falling back to BaseACL would throw ("Acl not defined for inserts") and
 * roll the whole creation transaction back — so canvas/channel creation from the Zero (dashboard)
 * path would fail server-side.
 *
 * We allow the insert but pin it to the caller's own workspace: you may only create a group your
 * workspace hosts (the invited side is NULL in this phase). Update/delete/upsert stay denied via
 * BaseACL's throwing defaults — no mutator performs them.
 *
 * The connectId is chosen by the client (so the optimistic and server runs write the same value),
 * and Zero reach joins on connectId alone. A connectId that already belongs to another group, canvas
 * or channel is refused: otherwise a member who knows another workspace's connectId could make
 * their own workspace a host of that group and reach its canvas.
 */
export class ConnectGroupACL extends BaseACL<'connect_group'> {
  async canInsert(
    args: InsertValue<TableSchema<'connect_group'>>,
    tx: Transaction<Schema>,
  ): Promise<void> {
    if (args.hostWorkspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError(
        'connect_group insert failed: hostWorkspaceId must be the caller workspace',
        'connect_group',
      );
    }
    if (args.invitedWorkspaceId != null) {
      throw new MutationACLError('connect_group insert failed: only a host row can be created here', 'connect_group');
    }
    // The connectId must be new. The entity being created (args.entityId) already carries it, since
    // the create mutator inserts the canvas/channel row first; any other row with it is a reuse.
    const [group, canvas, channel] = await Promise.all([
      tx.run(zql.connect_group.where('connectId', args.connectId).one()),
      tx.run(zql.canvases.where('connectId', args.connectId).where('id', '!=', args.entityId).one()),
      tx.run(zql.channels.where('connectId', args.connectId).where('id', '!=', args.entityId).one()),
    ]);
    if (group || canvas || channel) {
      throw new MutationACLError('connect_group insert failed: connectId is already in use', 'connect_group');
    }
  }
}
