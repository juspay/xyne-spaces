import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  ChannelScopeType,
  ChannelVisibility,
  type ChannelParticipant,
  type ChannelUserStatus,
  type User,
} from '@xyne/shared';
import type { VisibleChannel } from '@xyne/shared/hooks';

import { useAuth } from '@/src/contexts/AuthContext';
import { getChannelDisplayName } from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { parseDMParticipantIds } from '@/src/utils/channel-utils';
import { queries } from '@/src/zero/queries';

import { chatDbFor, useChatDb } from '../chatDb';
import type { ChatDb } from '../db/open';
import { opsVersion, subscribeOps } from '../ops/store';
import {
  mirrorChannelStatus,
  mirrorParticipants,
  mirrorUsers,
  mirrorVisibleChannels,
  withPendingReads,
  type StatusWithChannel,
} from './mirror';
import {
  directoryVersion,
  isLive,
  isStatusAnswered,
  readChannel,
  readChannelUserStatus,
  readParticipants,
  readUser,
  subscribeDirectory,
  type DirectoryTable,
} from './store';

const useDb = (): ChatDb | null => {
  const state = useChatDb();
  return state.status === 'ready' ? state.db : null;
};

// Re-renders on a write to the table; returns its version.
const useTable = (table: DirectoryTable): number =>
  useSyncExternalStore(
    useCallback((l: () => void) => subscribeDirectory(table, l), [table]),
    () => directoryVersion(table),
  );

const warn =
  (what: string) =>
  (error: unknown): void =>
    console.warn(`[chat-directory] ${what} failed:`, error);

// One stored row; the same object until its table is written, so readers of other rows
// re-render only when that table changes.
function useRow<T>(
  table: DirectoryTable,
  key: string,
  read: (db: ChatDb, key: string) => T | null,
): T | undefined {
  const db = useDb();
  return (
    useSyncExternalStore(
      useCallback((l: () => void) => subscribeDirectory(table, l), [table]),
      () => (db && key ? read(db, key) : null),
    ) ?? undefined
  );
}

export const useLocalUser = (userId: string): User | undefined => useRow('users', userId, readUser);

export function useLocalSelf(): User | undefined {
  const { user } = useAuth();
  return useLocalUser(user?.user_id ?? '');
}

/** The stored users with these ids, by id (missing ones left out). */
export function useLocalUsers(userIds: readonly string[]): ReadonlyMap<string, User> {
  const db = useDb();
  const version = useTable('users');
  const key = userIds.join(',');
  return useMemo(() => {
    const found = new Map<string, User>();
    if (!db) return found;
    for (const id of key ? key.split(',') : []) {
      const user = readUser(db, id);
      if (user) found.set(id, user);
    }
    return found;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals a write
  }, [db, key, version]);
}

export const useLocalChannel = (channelId: string): VisibleChannel | undefined =>
  useRow('channels', channelId, readChannel);

export const useLocalChannelUserStatus = (channelId: string): ChannelUserStatus | undefined =>
  useRow('channel_user_status', channelId, readChannelUserStatus);

/** Whether a table holds the server's live answer yet (before that, a missing row may be late). */
export function useDirectoryLive(table: DirectoryTable): boolean {
  const db = useDb();
  useTable(table);
  return db ? isLive(db, table) : false;
}

/** Member, not a member, or not known yet (no stored status and no server answer). */
export function useLocalMembership(channelId: string): 'member' | 'non-member' | 'unknown' {
  const db = useDb();
  const status = useLocalChannelUserStatus(channelId);
  if (status) return 'member';
  return db && channelId && isStatusAnswered(db, channelId) ? 'non-member' : 'unknown';
}

/** Mount once per open chat: keeps its channel status in SQLite (closed ones too). */
export function useChannelUserStatusSync(channelId: string): void {
  const db = useDb();
  const [status, details] = useQuery(queries.getChannelUserStatus({ channelId }), {
    enabled: db !== null && channelId !== '',
  });
  useEffect(() => {
    if (!db || !channelId || details.type !== 'complete') return;
    mirrorChannelStatus(db, channelId, status ?? null).catch(warn('status write'));
  }, [db, channelId, details.type, status]);
}

/**
 * The open chat's channel and whether to offer "Join" (a public channel I am not in), from
 * SQLite. Mount once per open chat: it also keeps the chat's status synced.
 */
export function useLocalJoinableChannel(channelId: string): {
  channel: VisibleChannel | undefined;
  shouldShowJoinChannel: boolean;
} {
  useChannelUserStatusSync(channelId);
  const channel = useLocalChannel(channelId);
  const membership = useLocalMembership(channelId);
  return {
    channel,
    shouldShowJoinChannel:
      channel?.scopeType === ChannelScopeType.DEFAULT &&
      channel.visibility === ChannelVisibility.PUBLIC &&
      !channel.isArchived &&
      membership === 'non-member',
  };
}

/** A channel's members from SQLite; while `sync`, Zero's answer is written there first. */
export function useLocalParticipants(
  channelId: string,
  sync: boolean,
): readonly ChannelParticipant[] {
  const db = useDb();
  const [participants, details] = useQuery(queries.channelParticipants({ channelId }), {
    enabled: sync && db !== null && channelId !== '',
  });
  useEffect(() => {
    if (!db || !channelId || details.type !== 'complete') return;
    mirrorParticipants(db, channelId, participants).catch(warn('members write'));
  }, [db, channelId, details.type, participants]);
  const version = useTable('channel_participants');
  return useMemo(
    () => (db && channelId ? readParticipants(db, channelId) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals a write
    [db, channelId, version],
  );
}

/**
 * Mounted where the app loads its directory (InitialStateLoader): writes the users and my
 * visible channels into SQLite. `*Live` marks the server's answer; before it, a cached copy only
 * seeds empty tables.
 */
export function useMirrorDirectory(input: {
  enabled: boolean;
  owner: { userId: string; workspaceId: string } | null;
  users: readonly { id: string }[];
  usersLive: boolean;
  statuses: readonly StatusWithChannel[];
  statusesLive: boolean;
}): void {
  const { enabled, owner, users, usersLive, statuses, statusesLive } = input;
  const userId = owner?.userId;
  const workspaceId = owner?.workspaceId;
  useEffect(() => {
    if (!enabled || !userId || !workspaceId || users.length === 0) return;
    void chatDbFor({ userId, workspaceId })
      ?.then(db => mirrorUsers(db, users, usersLive))
      .catch(warn('users write'));
  }, [enabled, userId, workspaceId, users, usersLive]);
  useEffect(() => {
    if (!enabled || !userId || !workspaceId) return;
    if (!statusesLive && statuses.length === 0) return;
    void chatDbFor({ userId, workspaceId })
      ?.then(db => mirrorVisibleChannels(db, statuses, statusesLive))
      .catch(warn('channels write'));
  }, [enabled, userId, workspaceId, statuses, statusesLive]);
}

/**
 * `statuses` with the read positions set on this phone that the server has not taken yet, worked
 * out again whenever pending ops change; the list then keeps them through Zero's refreshes.
 */
export function useWithPendingReads<T extends StatusWithChannel>(
  enabled: boolean,
  statuses: T[],
): T[] {
  const db = useDb();
  const ops = useSyncExternalStore(subscribeOps, opsVersion);
  return useMemo(
    () => (enabled && db ? withPendingReads(db, statuses) : statuses),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
    [enabled, db, statuses, ops],
  );
}

/**
 * What a chat header shows, from SQLite: the channel, its title (DM names from stored users),
 * the people it names, my status, the members (synced while `sync`), and whether channels and
 * users hold the server's answer yet (until then a missing one may only be late).
 */
export type LocalHeaderSources = {
  channel: VisibleChannel | undefined;
  displayName: string;
  usersById: ReadonlyMap<string, User>;
  status: ChannelUserStatus | undefined;
  participants: readonly ChannelParticipant[];
  channelsLive: boolean;
  usersLive: boolean;
};

export function useLocalHeaderSources(
  channelId: string,
  currentUserId: string,
  sync: boolean,
): LocalHeaderSources {
  const channel = useLocalChannel(channelId);
  const named = useMemo(
    () =>
      channel && channel.scopeType !== ChannelScopeType.DEFAULT
        ? [...new Set([...parseDMParticipantIds(channel), currentUserId])]
        : [currentUserId],
    [channel, currentUserId],
  );
  const usersById = useLocalUsers(named);
  const displayName = useMemo(
    () =>
      channel ? getChannelDisplayName(channel, currentUserId, [...usersById.values()]) : 'Unknown',
    [channel, currentUserId, usersById],
  );
  return {
    channel,
    displayName,
    usersById,
    status: useLocalChannelUserStatus(channelId),
    participants: useLocalParticipants(channelId, sync),
    channelsLive: useDirectoryLive('channels'),
    usersLive: useDirectoryLive('users'),
  };
}
