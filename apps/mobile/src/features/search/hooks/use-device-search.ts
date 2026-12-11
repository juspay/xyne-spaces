import { useSelector } from '@xstate/react';
import { useMemo } from 'react';
import { ChannelScopeType, ChannelType, ChannelVisibility, isDeskChannelType } from '@xyne/shared';

import { useAuth } from '@/src/contexts/AuthContext';
import { usePeopleSearch } from '@/src/features/global-search/hooks/use-directory-search';
import type { SearchPersonItem } from '@/src/features/global-search/types';
import { createNameSearch } from '@/src/features/global-search/utils/directory-search';
import { useAllChannels } from '@/src/hooks/useChannels';
import { useHydrateWorkspaceChannels } from '@/src/hooks/useHydrateWorkspaceChannels';
import { useUsers } from '@/src/hooks/useUsers';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import {
  getChannelDisplayName,
  getDmAvatarUserIds,
  getOtherParticipantIds,
  getUserDisplayName,
  isGroupDMChannel,
} from '@/src/utils/channel-utils';

/** How many of each a search returns; the All tab shows fewer. */
const LIMIT = 30;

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

export type DeviceGroup = {
  id: string;
  title: string;
  avatarUserIds: string[];
  isStarred: boolean;
};

export type DeviceResults = {
  people: readonly SearchPersonItem[];
  channels: readonly DeviceChannel[];
  groups: readonly DeviceGroup[];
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
type IndexedGroup = {
  id: string;
  name: string;
  title: string;
  avatarUserIds: string[];
  participantNames: string[];
};

const selectVisibleChannels = (state: { context: { visibleChannels: unknown[] } }): unknown[] =>
  state.context.visibleChannels;
const selectStatuses = (state: {
  context: { userChannelStatuses: ChannelStatus[] };
}): ChannelStatus[] => state.context.userChannelStatuses;

/**
 * People, channels and group chats matching `query`, searched on the device
 * from synced state. The indexes hold names only, so a message arriving (an
 * unread count changing) never rebuilds them; unread, starred and closed are
 * looked up for the rows returned.
 */
export function useDeviceSearch(query: string): DeviceResults {
  const { user } = useAuth();
  const currentUserId = user?.user_id ?? '';
  const users = useUsers();
  const allChannels = useAllChannels();
  const visibleChannels = useSelector(stateMachineActor, selectVisibleChannels);
  const statuses = useSelector(stateMachineActor, selectStatuses);
  useHydrateWorkspaceChannels(true);

  const people = usePeopleSearch(query, LIMIT);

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

  const groupIndex = useMemo(() => {
    if (!currentUserId) return [];
    const usersById = new Map(users.map(candidate => [candidate.id, candidate]));
    const groups: IndexedGroup[] = [];
    for (const channel of visibleChannels as { id: string; scopeType: unknown }[]) {
      if (!isGroupDMChannel(channel.scopeType as never)) continue;
      const participantNames = getOtherParticipantIds(channel as never, currentUserId)
        .map(id => usersById.get(id))
        .filter(candidate => candidate !== undefined)
        .map(candidate => getUserDisplayName(candidate).toLowerCase());
      if (participantNames.length === 0) continue;
      const title = getChannelDisplayName(channel as never, currentUserId, usersById as never);
      groups.push({
        id: channel.id,
        name: title,
        title,
        avatarUserIds: getDmAvatarUserIds(channel as never, currentUserId),
        participantNames,
      });
    }
    return groups;
  }, [currentUserId, users, visibleChannels]);

  const statusById = useMemo(
    () => new Map(statuses.map(status => [status.channelId, status])),
    [statuses],
  );

  const channels = useMemo((): readonly DeviceChannel[] => {
    const trimmed = query.trim().replace(/^#/, '');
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
  }, [channelIndex, query, statusById]);

  const groups = useMemo((): readonly DeviceGroup[] => {
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/[,\s]+/)
      .filter(Boolean);
    const ranked: { group: IndexedGroup; score: number }[] = [];
    for (const group of groupIndex) {
      const status = statusById.get(group.id);
      if (status?.isDeleted || status?.isClosed) continue;
      // Every word has to match someone in the group.
      let total = 0;
      for (const token of tokens) {
        const rank = tokenRank(group.participantNames, token);
        if (rank === null) {
          total = -1;
          break;
        }
        total += rank;
      }
      if (total >= 0)
        ranked.push({ group, score: tokens.length === 0 ? 0 : total / tokens.length });
    }
    return ranked
      .sort((a, b) => a.score - b.score || a.group.title.localeCompare(b.group.title))
      .slice(0, LIMIT)
      .map(({ group }) => ({
        id: group.id,
        title: group.title,
        avatarUserIds: group.avatarUserIds,
        isStarred: statusById.get(group.id)?.isStarred ?? false,
      }));
  }, [groupIndex, query, statusById]);

  return { people, channels, groups };
}

/** 0 for a prefix, 1 for a word's start, 2 for anywhere; null when nothing matches. */
function tokenRank(names: readonly string[], token: string): number | null {
  let best: number | null = null;
  for (const name of names) {
    const rank = name.startsWith(token)
      ? 0
      : name.includes(` ${token}`)
        ? 1
        : name.includes(token)
          ? 2
          : null;
    if (rank !== null && (best === null || rank < best)) best = rank;
  }
  return best;
}
