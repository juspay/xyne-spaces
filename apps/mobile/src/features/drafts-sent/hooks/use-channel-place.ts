import { useSelector } from '@xstate/react';
import type { ChannelScopeType } from '@xyne/shared';

import { normalizeScopeType } from '@/src/features/bookmarks/bookmark-utils';
import { getChannelDisplayName } from '@/src/hooks/useChannels';
import { stateMachineActor } from '@/src/machines/appStateMachine';

export type ChannelPlace = {
  /** The channel's or the DM partner's name, or "Conversation" while unknown. */
  name: string;
  scopeType: ChannelScopeType | undefined;
};

/** Where a draft, scheduled or sent message goes, as the classic row reads it. */
export function useChannelPlace(channelId: string, currentUserId: string): ChannelPlace {
  const users = useSelector(stateMachineActor, state => state.context.users);
  const channels = useSelector(stateMachineActor, state => state.context.allChannels);
  const visibleChannels = useSelector(stateMachineActor, state => state.context.visibleChannels);
  const channel =
    channels.find(entry => entry.id === channelId) ??
    visibleChannels.find(entry => entry.id === channelId);
  return {
    name:
      (channel ? getChannelDisplayName(channel, currentUserId, users) : undefined) ??
      'Conversation',
    scopeType: normalizeScopeType(channel?.scopeType),
  };
}
