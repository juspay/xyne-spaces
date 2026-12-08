import { useSelector } from '@xstate/react';

import { AGENT_ACTOR_TYPES } from '@/src/features/activity/domain/activityActorFilter';
import { stateMachineActor } from '@/src/machines/stateMachine';

type Users = ReadonlyArray<{ id: string; userType?: string | null | undefined }>;

// One set per users array, shared by every row: the selector runs on each store
// change, and a lookup per row stays constant instead of a scan of the list.
const agentIdsByUsers = new WeakMap<Users, ReadonlySet<string>>();

/** The ids of the bots, apps and agents among `users`, built once per array. */
export function agentIdsOf(users: Users): ReadonlySet<string> {
  let ids = agentIdsByUsers.get(users);
  if (!ids) {
    const agentTypes: readonly (string | null | undefined)[] = AGENT_ACTOR_TYPES;
    ids = new Set(users.filter(user => agentTypes.includes(user.userType)).map(user => user.id));
    agentIdsByUsers.set(users, ids);
  }
  return ids;
}

/**
 * Whether a sender is a bot, app or agent. A narrow read of the workspace
 * users the app already holds: it re-renders the row only when this answer
 * changes, and never starts a query, so a sender missing from the set is
 * simply not tagged.
 */
export function useSenderIsAgent(senderId: string): boolean {
  return useSelector(stateMachineActor, state =>
    senderId ? agentIdsOf(state.context.users).has(senderId) : false,
  );
}
