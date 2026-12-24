import { useEffect, useMemo, useRef, useState } from 'react';
import { useAllVisibleChannels, useUserChannelStatuses } from './useChannels';
import { useUsers } from './useUsers';
import { useAuth } from '@/src/contexts/AuthContext';
import { getChannelDisplayName, isDMChannel } from '@/src/utils/channel-utils';
import { sortChannelsByRecency } from './useChannelList';
import type { VisibleChannel } from '@/src/machines/stateMachine';
import type { DmConversation } from './useDmsPaginatedMessagesV2';
import { useZero } from './useZero';
import { Event, logger } from '@/src/utils/logger';
import { queries } from '@/src/zero/queries';

export type StarredDmEntry = {
  channelId: string;
  title: string;
  unreadCount: number;
  lastViewedAt?: number;
  lastViewedConversationId?: string;
  channel: VisibleChannel;
};

/**
 * Starred DMs, freshest first, sourced from the same channels queries the
 * channels tab already runs — cheap read, no extra subscription machinery.
 */
export function useStarredDms(): StarredDmEntry[] {
  const { user } = useAuth();
  const currentUserId = user?.user_id ?? '';
  const visibleChannels = useAllVisibleChannels();
  const userChannelStatuses = useUserChannelStatuses();
  const users = useUsers();

  const usersById = useMemo(() => new Map(users.map(u => [u.id, u] as const)), [users]);

  return useMemo(() => {
    const statusByChannelId = new Map(userChannelStatuses.map(s => [s.channelId, s] as const));

    const starred: VisibleChannel[] = [];
    for (const channel of visibleChannels) {
      if (!isDMChannel(channel.scopeType)) continue;
      const status = statusByChannelId.get(channel.id);
      if (!status?.isStarred) continue;
      starred.push(channel);
    }

    return sortChannelsByRecency(starred).map(channel => {
      const status = statusByChannelId.get(channel.id);
      return {
        channelId: channel.id,
        title: getChannelDisplayName(channel, currentUserId, usersById),
        unreadCount: status?.unreadCount ?? 0,
        ...(status?.lastViewedAt !== undefined ? { lastViewedAt: status.lastViewedAt } : {}),
        ...(status?.lastViewedConversationId
          ? { lastViewedConversationId: status.lastViewedConversationId }
          : {}),
        channel,
      };
    });
  }, [visibleChannels, userChannelStatuses, usersById, currentUserId]);
}

/**
 * Last messages of the starred DMs the loaded pages do not reach, read once
 * each; `undefined` for a DM without messages. New activity moves a DM into the
 * live first page, which then wins.
 */
export function useStarredDmConversations(
  starredDms: readonly StarredDmEntry[],
  loaded: ReadonlyMap<string, DmConversation>,
  enabled: boolean,
): ReadonlyMap<string, DmConversation | undefined> {
  const zero = useZero();
  const requested = useRef(new Set<string>());
  const [conversations, setConversations] = useState<
    ReadonlyMap<string, DmConversation | undefined>
  >(() => new Map());

  useEffect(() => {
    if (!enabled) return;
    const ids = starredDms
      .map(entry => entry.channelId)
      .filter(id => !loaded.has(id) && !requested.current.has(id));
    if (ids.length === 0) return;
    ids.forEach(id => requested.current.add(id));

    void Promise.all(
      ids.map(async channelId => {
        try {
          const conversation = await zero.run(
            queries.channelLatestMessage({ channelId, isMember: true }),
            { type: 'complete' },
          );
          return [channelId, conversation] as const;
        } catch (error) {
          // Asked for again the next time the list changes.
          requested.current.delete(channelId);
          logger.warn(Event.LOTUS_LIST_SYNC, {
            listType: 'dm_list',
            stage: 'starred_preview',
            status: 'error',
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
      }),
    ).then(results => {
      const found = results.filter(result => result !== null);
      if (found.length > 0) setConversations(current => new Map([...current, ...found]));
    });
  }, [enabled, loaded, starredDms, zero]);

  return conversations;
}
