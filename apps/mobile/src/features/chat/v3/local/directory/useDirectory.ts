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

import { chatDbFor } from '../chatDb';
import type { ChatDb } from '../db/open';
import { mirrorDmList, withPendingDmWork } from './dmList';
import { warn } from './known';
import {
  useCurrentDb,
  useOpsVersion,
  useOutboxVersion,
  useOwnerDb,
  useStoredRead,
} from './useStored';
import {
  mirrorChannelStatus,
  mirrorParticipants,
  mirrorUsers,
  mirrorVisibleChannels,
  withPendingStatusOps,
  type StatusWithChannel,
} from './mirror';
import {
  directoryVersion,
  isLive,
  isStatusAnswered,
  readChannel,
  readAllUsers,
  readChannelUserStatus,
  readDmList,
  readOpenStatuses,
  readParticipants,
  readUser,
  subscribeDirectory,
  type DirectoryTable,
  type DmListRow,
  type VisibleStatusRow,
} from './store';

const useDb = (): ChatDb | null => useCurrentDb(true);

// Re-renders on a write to the table; returns its version.
const useTable = (table: DirectoryTable): number =>
  useSyncExternalStore(
    useCallback((l: () => void) => subscribeDirectory(table, l), [table]),
    () => directoryVersion(table),
  );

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
 * visible channels into SQLite, as Zero sends them (never with my pending ops laid over). `*Live`
 * marks the server's answer; before it, a cached copy only fills empty tables.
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
    // An empty answer never empties the directory.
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

const NO_USERS: readonly User[] = [];
const NO_STATUSES: readonly VisibleStatusRow[] = [];

/**
 * Mounted where the app store is filled (InitialStateLoader): every stored user and my stored
 * open statuses with their channels, for the owner. Empty while off, before the owner's database
 * opens, or while it holds none; the same arrays until a write changes them.
 */
export function useStoredDirectory(
  enabled: boolean,
  userId: string | undefined,
  workspaceId: string | null,
): { users: readonly User[]; statuses: readonly VisibleStatusRow[] } {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const users = useStoredRead(db, ['users'], readAllUsers, NO_USERS);
  const statuses = useStoredRead(
    db,
    ['channel_user_status', 'channels'],
    readOpenStatuses,
    NO_STATUSES,
  );
  return useMemo(() => ({ users, statuses }), [users, statuses]);
}

/**
 * Where the DM list writes each page Zero gives it (`isLive`: a server answer; a cached copy only
 * fills an empty table). Nothing is written while another owner's database is open.
 */
export function storeDmListPage(
  owner: { userId: string; workspaceId: string },
  rows: readonly DmListRow[],
  isLive: boolean,
): void {
  if (rows.length === 0) return;
  void chatDbFor(owner)
    ?.then(db => mirrorDmList(db, rows, isLive))
    .catch(warn('DM list write'));
}

/**
 * The stored DM list, most recent first, for the owner, with my unsent messages and pending edits
 * laid over it (see `withPendingDmWork`); null while off or before the owner's database opens. The
 * same array until a write, an unsent message or a pending op changes it.
 */
export function useStoredDmList(
  enabled: boolean,
  userId: string | undefined,
  workspaceId: string | null | undefined,
): readonly DmListRow[] | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  const rows = useStoredRead(db, ['channel_stats'], readDmList, null);
  const unsent = useOutboxVersion(enabled);
  const ops = useOpsVersion(enabled);
  return useMemo(
    () => (db && rows ? withPendingDmWork(db, rows) : rows),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the versions signal a change
    [db, rows, unsent, ops],
  );
}

/**
 * `statuses` with my pending status ops laid over them (see `withPendingStatusOps`), worked out
 * again whenever pending ops change. Only for showing: never store what this returns. While off,
 * `statuses` as they are, with no subscription.
 */
export function useWithPendingStatusOps<T extends StatusWithChannel>(
  enabled: boolean,
  statuses: T[],
): T[] {
  const db = useCurrentDb(enabled);
  const ops = useOpsVersion(enabled);
  return useMemo(
    () => (db ? withPendingStatusOps(db, statuses) : statuses),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
    [db, statuses, ops],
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
