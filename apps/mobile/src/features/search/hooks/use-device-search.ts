import { useSelector } from '@xstate/react';
import { useMemo } from 'react';
import { ChannelScopeType, ChannelType, ChannelVisibility, isDeskChannelType } from '@xyne/shared';

import {
  useGroupDmsSearch,
  usePeopleSearch,
} from '@/src/features/global-search/hooks/use-directory-search';
import type { SearchGroupDmItem, SearchPersonItem } from '@/src/features/global-search/types';
import { createNameSearch } from '@/src/features/global-search/utils/directory-search';
import { useAllChannels } from '@/src/hooks/useChannels';
import { useHydrateWorkspaceChannels } from '@/src/hooks/useHydrateWorkspaceChannels';
import { stateMachineActor } from '@/src/machines/appStateMachine';

/** Every match: the lists recycle their rows, so a long one costs little. */
const LIMIT = Infinity;

type ChannelStatus = {
  channelId: string;
  isDeleted?: boolean;
  isClosed?: boolean;
  isStarred?: boolean;
  unreadCount?: number;
};

export type DeviceChannel = {
  id: string;
  name: string;
  isPrivate: boolean;
  unreadCount: number;
  isStarred: boolean;
};

export type DeviceResults = {
  people: readonly SearchPersonItem[];
  groupDms: readonly SearchGroupDmItem[];
  channels: readonly DeviceChannel[];
};

type IndexedChannel = { id: string; name: string; isPrivate: boolean };
/** The fields read off a synced channel. */
type RawChannel = {
  id: string;
  name?: unknown;
  type?: string;
  scopeType?: unknown;
  visibility?: unknown;
  isArchived?: boolean;
};

const selectVisibleChannels = (state: { context: { visibleChannels: unknown[] } }): unknown[] =>
  state.context.visibleChannels;
const selectStatuses = (state: {
  context: { userChannelStatuses: ChannelStatus[] };
}): ChannelStatus[] => state.context.userChannelStatuses;

/**
 * People, group DMs and channels matching `query`, searched on the device from synced
 * state; with no query, all of them. The indexes hold names only, so a message arriving (an
 * unread count changing) never rebuilds them; unread, starred and closed are
 * looked up for the rows returned.
 *
 * People and channels have a query each, as searching every person takes tens of
 * milliseconds: null leaves that one out.
 */
export function useDeviceSearch(
  peopleQuery: string | null,
  channelsQuery: string | null,
): DeviceResults {
  const allChannels = useAllChannels();
  const visibleChannels = useSelector(stateMachineActor, selectVisibleChannels);
  const statuses = useSelector(stateMachineActor, selectStatuses);
  useHydrateWorkspaceChannels(true);

  const people = usePeopleSearch(peopleQuery, LIMIT);
  const groupDms = useGroupDmsSearch(peopleQuery);

  const channelIndex = useMemo(() => {
    const byId = new Map<string, IndexedChannel>();
    // Public channels anyone can join, from the workspace catalogue.
    for (const channel of allChannels as unknown as RawChannel[]) {
      const type = channel.type;
      if (type !== ChannelType.DEFAULT && !isDeskChannelType(type)) continue;
      if (channel.scopeType !== ChannelScopeType.DEFAULT) continue;
      if (channel.visibility !== ChannelVisibility.PUBLIC || channel.isArchived) continue;
      if (typeof channel.name !== 'string' || channel.name === '') continue;
      byId.set(channel.id, {
        id: channel.id,
        name: channel.name,
        isPrivate: false,
      });
    }
    // The ones you are in, private ones too.
    for (const channel of visibleChannels as RawChannel[]) {
      if (channel.scopeType !== ChannelScopeType.DEFAULT) continue;
      if (typeof channel.name !== 'string' || channel.name === '') continue;
      byId.set(channel.id, {
        id: channel.id,
        name: channel.name,
        isPrivate: channel.visibility === ChannelVisibility.PRIVATE,
      });
    }
    const list = [...byId.values()];
    return { list, search: createNameSearch(list) };
  }, [allChannels, visibleChannels]);

  const statusById = useMemo(
    () => new Map(statuses.map(status => [status.channelId, status])),
    [statuses],
  );

  const channels = useMemo((): readonly DeviceChannel[] => {
    if (channelsQuery === null) return [];
    const trimmed = channelsQuery.trim().replace(/^#/, '');
    const open = (channel: IndexedChannel): boolean => {
      const status = statusById.get(channel.id);
      return !status?.isDeleted && !status?.isClosed;
    };
    const withStatus = (channel: IndexedChannel): DeviceChannel => {
      const status = statusById.get(channel.id);
      return {
        ...channel,
        unreadCount: status?.unreadCount ?? 0,
        isStarred: status?.isStarred ?? false,
      };
    };
    if (trimmed === '') {
      // Before anything is typed: starred first.
      return channelIndex.list
        .filter(open)
        .map(withStatus)
        .sort((a, b) => Number(b.isStarred) - Number(a.isStarred))
        .slice(0, LIMIT);
    }
    return channelIndex
      .search(trimmed, LIMIT * 2)
      .filter(open)
      .slice(0, LIMIT)
      .map(withStatus);
  }, [channelIndex, channelsQuery, statusById]);

  return { people, groupDms, channels };
}
