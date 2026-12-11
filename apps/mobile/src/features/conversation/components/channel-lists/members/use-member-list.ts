import { useCallback, useMemo } from 'react';
import { ChannelRole } from '@xyne/shared';

import { useAuthContextValues } from '@/src/contexts/AuthContext';
import {
  canRemoveParticipantsInChannel,
  getMemberActionFlags,
  getMemberActions,
  type MemberAction,
  type MemberActionId,
} from '@/src/features/chat/channel-members/channel-member-actions';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useChannelMemberActions } from '@/src/hooks/useChannelMemberActions';
import { useChannelDisplayName, useVisibleChannelById } from '@/src/hooks/useChannels';
import { useUsers } from '@/src/hooks/useUsers';
import { queries } from '@/src/zero/queries';

export type Member = {
  userId: string;
  name: string;
  role: 'Creator' | 'Admin' | 'Member';
  /** What the viewer may do to this person: change their role, remove them. */
  actions: MemberAction[];
};

function rank(member: Member): number {
  return member.role === 'Creator' ? 0 : member.role === 'Admin' ? 1 : 2;
}

type MemberList = {
  members: Member[];
  onAction: (action: MemberActionId, member: Member) => void;
  channel: ReturnType<typeof useVisibleChannelById>;
  channelName: string;
  memberActions: ReturnType<typeof useChannelMemberActions>;
};

/**
 * Who is in a conversation, the creator and admins first and then everyone by
 * name, with what the viewer may do to each (the creator changes roles,
 * admins remove people) and the actions themselves.
 */
export function useMemberList(channelId: string): MemberList {
  const { userID: currentUserId } = useAuthContextValues();
  const allUsers = useUsers();
  const channel = useVisibleChannelById(channelId);
  const channelName = useChannelDisplayName(channel, currentUserId);
  const createdBy = channel?.createdBy ?? '';
  // The same query the info screen holds, so it is already local.
  const [participants] = useCachedQuery(queries.channelParticipants({ channelId }), {
    enabled: !!channelId,
  });
  const memberActions = useChannelMemberActions(channelId);
  const { makeAdmin, removeAdmin, requestRemove } = memberActions;

  const members = useMemo((): Member[] => {
    const names = new Map(allUsers.map(user => [user.id, user.name]));
    const currentUserIsAdmin = participants.some(
      participant => participant.userId === currentUserId && participant.role === ChannelRole.ADMIN,
    );
    const canRemoveParticipants = canRemoveParticipantsInChannel({
      scopeType: channel?.scopeType,
      currentUserIsAdmin,
    });
    return participants
      .map((participant): Member => {
        const isCreator = participant.userId === createdBy;
        const isAdmin = participant.role === ChannelRole.ADMIN;
        const flags = getMemberActionFlags({
          currentUserId: currentUserId ?? '',
          isChannelCreator: createdBy !== '' && createdBy === currentUserId,
          canRemoveParticipants,
          targetUserId: participant.userId,
          targetIsCreator: isCreator,
        });
        return {
          userId: participant.userId,
          name: names.get(participant.userId) ?? '',
          role: isCreator ? 'Creator' : isAdmin ? 'Admin' : 'Member',
          actions: getMemberActions({
            canManage: flags.canManage,
            canRemove: flags.canRemove,
            targetIsAdmin: isAdmin,
          }),
        };
      })
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [allUsers, channel?.scopeType, createdBy, currentUserId, participants]);

  const onAction = useCallback(
    (action: MemberActionId, member: Member): void => {
      if (action === 'make-admin') makeAdmin(member.userId);
      else if (action === 'remove-admin') removeAdmin(member.userId);
      else requestRemove({ userId: member.userId, name: member.name || member.userId });
    },
    [makeAdmin, removeAdmin, requestRemove],
  );

  return { members, onAction, channel, channelName, memberActions };
}

/**
 * The members whose name has the query in it, those it starts first, as the
 * classic members screen searched; an exact user id finds its person too.
 */
export function searchMembers(members: readonly Member[], query: string): readonly Member[] {
  const q = query.trim().toLowerCase();
  if (q === '') return members;
  return members
    .filter(member => member.name.toLowerCase().includes(q) || member.userId.toLowerCase() === q)
    .sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q);
      const bStarts = b.name.toLowerCase().startsWith(q);
      if (aStarts !== bStarts) return aStarts ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}
