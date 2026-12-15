import type { PromiseWithServerResult, Zero } from '@rocicorp/zero';
import type { ChannelRole } from '@xyne/shared';

import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

/**
 * A channel's member changes from its Members screen, each its mutator's args. Ops on one member
 * reach the server in the order made. Ids are fixed when made, so a resend names the same rows.
 */
export type MemberOpArgs =
  | {
      kind: 'memberRole';
      channelId: string;
      targetUserId: string;
      newRole: ChannelRole;
      timestamp: number;
      conversationId: string;
      messageId: string;
      conversationParticipantId: string;
    }
  | { kind: 'memberRemove'; channelId: string; targetUserId: string; timestamp: number };

export const isMemberOp = (args: { kind: string }): args is MemberOpArgs =>
  args.kind === 'memberRole' || args.kind === 'memberRemove';

export const memberRowOf = (args: MemberOpArgs): string =>
  `member:${args.channelId}:${args.targetUserId}`;

export function mutateMemberOp(zero: Zero, args: MemberOpArgs): PromiseWithServerResult {
  if (args.kind === 'memberRemove') {
    const { channelId, targetUserId, timestamp: updatedAt } = args;
    return zero.mutate(mutators.channel.removeParticipant({ channelId, targetUserId, updatedAt }));
  }
  const { kind: _kind, ...rest } = args;
  return zero.mutate(mutators.channel.updateParticipantRole(rest));
}

/** The rows each mutator reads, loaded into Zero before it runs (see `hydrateFor`). */
export function memberReads(zero: Zero, args: MemberOpArgs): Promise<unknown>[] {
  const complete = { type: 'complete' } as const;
  const { channelId } = args;
  const reads: Promise<unknown>[] = [
    zero.run(queries.getChannelById({ channelId }), complete),
    zero.run(queries.channelParticipants({ channelId }), complete),
  ];
  if (args.kind === 'memberRemove') return reads;
  // The role change's system message names both people.
  return [
    ...reads,
    zero.run(queries.getUserById({ userId: zero.userID ?? '' }), complete),
    zero.run(queries.getUserById({ userId: args.targetUserId }), complete),
  ];
}

/**
 * Whether the server's members hold the end state of a member op sent before: the member has the
 * role (a second role change would insert its system message again), or is gone. A member gone
 * leaves a role change nothing to do.
 */
export function serverMembersHave(
  participants: readonly { userId: string; role?: unknown }[],
  args: MemberOpArgs,
): boolean {
  const member = participants.find(p => p.userId === args.targetUserId);
  return args.kind === 'memberRemove' ? !member : !member || member.role === args.newRole;
}
