import { useSelector } from '@xstate/react';
import { useCallback, useMemo } from 'react';
import { ChannelScopeType, type Channel } from '@xyne/shared';

import { useAuth } from '@/src/contexts/AuthContext';
import { useUsers } from '@/src/hooks/useUsers';
import { stateMachineActor, type User } from '@/src/machines/appStateMachine';
import { getChannelDisplayName, getUserDisplayName } from '@/src/utils/channel-utils';

/** Where a hit was said, as the server describes it. */
type HitPlace = {
  channelId?: string | undefined;
  /** More than zero when the hit's conversation is a thread. */
  replyCount?: number | undefined;
  senderId?: string | undefined;
};

export type MessageLabels = {
  /** "You", the sender's display name, or the server's name for them. */
  sender: (senderId: string | undefined, fallback: string) => string;
  /**
   * Where the hit is: "#design", a DM's other person, a group's members, or
   * "Thread in …" any of those. Null when the channel isn't synced and the hit
   * isn't in a thread.
   */
  location: (place: HitPlace) => string | null;
};

const selectVisibleChannels = (state: { context: { visibleChannels: unknown[] } }): unknown[] =>
  state.context.visibleChannels;

/**
 * Names for a message hit, from what is synced on the device. The server names
 * people by handle; this is the name the rest of the app shows. Anyone not
 * synced keeps the server's name.
 */
export function useMessageLabels(): MessageLabels {
  const { user } = useAuth();
  const currentUserId = user?.user_id ?? '';
  const users = useUsers();
  const visibleChannels = useSelector(stateMachineActor, selectVisibleChannels);

  const usersById = useMemo(
    () => new Map(users.map(person => [person.id, person as unknown as User])),
    [users],
  );
  const channelsById = useMemo(
    () => new Map((visibleChannels as Channel[]).map(channel => [channel.id, channel])),
    [visibleChannels],
  );

  const sender = useCallback(
    (senderId: string | undefined, fallback: string): string => {
      if (!senderId) return fallback;
      if (senderId === currentUserId) return 'You';
      const person = usersById.get(senderId);
      return person ? getUserDisplayName(person) || fallback : fallback;
    },
    [currentUserId, usersById],
  );

  const location = useCallback(
    ({ channelId, replyCount, senderId }: HitPlace): string | null => {
      const channel = channelId ? channelsById.get(channelId) : undefined;
      let place: string | null = null;
      if (channel) {
        if (channel.scopeType === ChannelScopeType.DEFAULT) {
          place = `#${channel.name}`;
        } else if (channel.scopeType === ChannelScopeType.DM && senderId !== currentUserId) {
          // The sender is the other person, so their name would only repeat.
          place = 'direct message';
        } else {
          place = getChannelDisplayName(channel, currentUserId, usersById);
        }
      }
      // A conversation with replies is a thread; its first message counts as in it too.
      if ((replyCount ?? 0) > 0) return place ? `Thread in ${place}` : 'Thread';
      if (place === 'direct message') return 'Direct message';
      return place;
    },
    [channelsById, currentUserId, usersById],
  );

  return useMemo(() => ({ sender, location }), [location, sender]);
}
