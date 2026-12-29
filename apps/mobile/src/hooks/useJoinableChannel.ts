import { useEffect, useMemo, useState } from 'react';
import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { getAllPending } from '@xyne/shared/messages';

import { CHAT_OPEN_SYNC_TIMEOUT_MS } from '@/src/features/chat/v2/components/chat/chat-list-policy';
import { useChannelById, useGetChannelUserStatus } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

type ChannelById = ReturnType<typeof useChannelById>;
type ChannelUserStatusById = ReturnType<typeof useGetChannelUserStatus>;
type ChannelMembershipState = 'unknown' | 'member' | 'non-member';

/** ACL `isMember`. Unknown channels and DMs stay members; a public channel with no status row does not. */
export function isChannelQueryMember(
  channel: { scopeType?: string | null | undefined } | null | undefined,
  membership: unknown,
): boolean {
  if (!channel) return true;
  if (
    channel.scopeType === ChannelScopeType.DM ||
    channel.scopeType === ChannelScopeType.GROUP_DM
  ) {
    return true;
  }
  return membership != null;
}

/**
 * Whether the server says a thread is gone or no longer yours to read. `isMember` above is a guess,
 * and a wrong one hides a readable thread, so an empty answer is asked again without it. The wait
 * is for a thread that is still syncing.
 */
export function useIsThreadUnreadable(conversationId: string, isMissing: boolean): boolean {
  const [thread, details] = useQuery(queries.threadConversationV2({ conversationId }), {
    enabled: isMissing && conversationId !== '',
  });
  const isConfirmed = isMissing && !thread && details.type === 'complete';
  const [unreadableId, setUnreadableId] = useState<string | null>(null);

  useEffect(() => {
    if (!isConfirmed) return;
    const timer = setTimeout(() => {
      // The server doesn't know a thread whose first message is still being sent.
      const isUnsent = getAllPending().some(
        entry => entry.kind === 'channel' && entry.conversationId === conversationId,
      );
      if (!isUnsent) setUnreadableId(conversationId);
    }, CHAT_OPEN_SYNC_TIMEOUT_MS);
    return (): void => {
      clearTimeout(timer);
      setUnreadableId(null);
    };
  }, [conversationId, isConfirmed]);

  return isConfirmed && unreadableId === conversationId;
}

export type JoinableChannelState = {
  channel: ChannelById;
  channelUserStatus: ChannelUserStatusById;
  isMember: boolean;
  shouldShowJoinChannel: boolean;
};

export function useJoinableChannel(channelId: string | null | undefined): JoinableChannelState {
  const resolvedChannelId = channelId ?? '';
  const channel = useChannelById(resolvedChannelId);
  const channelUserStatusFromState = useGetChannelUserStatus(resolvedChannelId);
  const channelUserStatusQuery = useMemo(
    () => queries.getChannelUserStatus({ channelId: resolvedChannelId }),
    [resolvedChannelId],
  );
  const [channelUserStatusFromQuery, channelUserStatusDetails] = useQuery(channelUserStatusQuery, {
    enabled: channelUserStatusFromState === undefined && resolvedChannelId !== '',
  });

  return useMemo(() => {
    const channelUserStatus = channelUserStatusFromState ?? channelUserStatusFromQuery;
    const membershipState: ChannelMembershipState = channelUserStatus
      ? 'member'
      : channelUserStatusDetails.type === 'complete'
        ? 'non-member'
        : 'unknown';
    const isMember = Boolean(channelUserStatus);
    const shouldShowJoinChannel =
      channel?.scopeType === ChannelScopeType.DEFAULT &&
      channel.visibility === ChannelVisibility.PUBLIC &&
      !channel.isArchived &&
      membershipState === 'non-member';

    return {
      channel,
      channelUserStatus,
      isMember,
      shouldShowJoinChannel,
    };
  }, [
    channel,
    channelUserStatusDetails.type,
    channelUserStatusFromQuery,
    channelUserStatusFromState,
  ]);
}
