import type { Query } from '@rocicorp/zero';
import type { Schema, Context } from '../../schema';
import { CallStatus, ChannelVisibility } from '../../schema';
import { BaseQueryACL } from '../core/base-acl';
import { participantRowWithCallAccess } from '../core/call-participant-access';
import { guestChannelAccessWhere, isGuestContext } from '../core/guest-acl-utils';

export class CallParticipantsACL extends BaseQueryACL<'call_participants'> {
  constructor(ctx: Context) {
    super(ctx, 'call_participants');
  }

  canSelect<TReturn>(query: Query<'call_participants', Schema, TReturn>): Query<'call_participants', Schema, TReturn> {
    if (isGuestContext(this.ctx)) {
      return query.whereExists('call', (call) =>
        call.where(({ or, and, exists, cmp }) =>
          or(
            cmp('createdByUserId', this.ctx.userID),
            exists('participants', (p) => participantRowWithCallAccess(p, this.ctx.userID)),
            // While the call runs, people outside it still load it, to ask to join and see the answer.
            and(
              cmp('status', CallStatus.ACTIVE),
              exists('participants', (p) => p.where('userId', this.ctx.userID)),
            ),
            exists('channel', (ch) =>
              ch
                .where('workspaceId', '=', this.ctx.workspaceId)
                .where(guestChannelAccessWhere(this.ctx)),
            )
          )
        )
      );
    }

    return query.whereExists('call', (call) =>
      call.where(({ or, and, exists, cmp }) =>
        or(
          cmp('createdByUserId', this.ctx.userID),
          exists('participants', (p) => participantRowWithCallAccess(p, this.ctx.userID)),
          // While the call runs, people outside it still load it, to ask to join and see the answer.
          and(
            cmp('status', CallStatus.ACTIVE),
            exists('participants', (p) => p.where('userId', this.ctx.userID)),
          ),
          exists('channel', (ch) =>
            ch
              .where('workspaceId', '=', this.ctx.workspaceId)
              .where('visibility', '=', ChannelVisibility.PUBLIC)
              .whereExists('participants', (p) => p.where('userId', this.ctx.userID))
          )
        )
      )
    );
  }
}
