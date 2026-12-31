import type { Query } from '@rocicorp/zero';
import type { Schema } from '../../schema';
import { InvitationResponse } from '../../schema';

/**
 * The user's participant row, when it gives them the call: not when the host removed them, nor
 * when they asked to join and are still waiting or were turned down. Someone invited who
 * declined keeps it. Same rule as participantHasCallAccess in the backend.
 */
export const participantRowWithCallAccess = <TReturn>(
  participant: Query<'call_participants', Schema, TReturn>,
  userId: string,
): Query<'call_participants', Schema, TReturn> =>
  participant
    .where('userId', userId)
    .where('removedBy', 'IS', null)
    .where(({ or, and, cmp }) =>
      or(
        cmp('response', 'IS', null),
        cmp('response', 'NOT IN', [
          InvitationResponse.REQUESTED,
          InvitationResponse.REJECTED,
          InvitationResponse.DECLINED,
        ]),
        // Requests turned down before REJECTED existed were saved as DECLINED; a request is its own inviter.
        and(cmp('response', InvitationResponse.DECLINED), cmp('invitedBy', '!=', userId)),
      ),
    );
