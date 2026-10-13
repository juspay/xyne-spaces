import type { ChannelParticipant, ChannelUserStatus, User } from '@xyne/shared';
import type { VisibleChannel } from '@xyne/shared/hooks';

import type { ChatDb } from '../db/open';

/** The backend tables a chat shows around its messages (see `db/schema.ts`). */
export type DirectoryTable = 'users' | 'channels' | 'channel_user_status' | 'channel_participants';

// Parsed rows by table and key, for one database; a write to a table drops that table's entries.
let cachedFor: ChatDb | null = null;
const cache = new Map<DirectoryTable, Map<string, unknown>>();
const versions = new Map<DirectoryTable, number>();
const listeners = new Map<DirectoryTable, Set<() => void>>();
// Tables written from a live server answer in this run: until then a missing row may only be late.
const live = new Set<DirectoryTable>();
// Channels whose status the server answered for in this run (a missing row then means none).
const statusAnswered = new Set<string>();

const forDb = (db: ChatDb): void => {
  if (cachedFor === db) return;
  cachedFor = db;
  cache.clear();
  live.clear();
  statusAnswered.clear();
};

export function subscribeDirectory(table: DirectoryTable, listener: () => void): () => void {
  const set = listeners.get(table) ?? new Set();
  set.add(listener);
  listeners.set(table, set);
  return () => set.delete(listener);
}

/** Changes on every write to the table; a store snapshot for useSyncExternalStore. */
export const directoryVersion = (table: DirectoryTable): number => versions.get(table) ?? 0;

/** After a write commits: drops the table's parsed rows and tells its readers. */
export function directoryChanged(db: ChatDb, table: DirectoryTable): void {
  forDb(db);
  cache.delete(table);
  versions.set(table, directoryVersion(table) + 1);
  listeners.get(table)?.forEach(l => l());
}

export function markLive(db: ChatDb, table: DirectoryTable): void {
  forDb(db);
  if (live.has(table)) return;
  live.add(table);
  directoryChanged(db, table);
}

export const isLive = (db: ChatDb, table: DirectoryTable): boolean => {
  forDb(db);
  return live.has(table);
};

export function markStatusAnswered(db: ChatDb, channelId: string): void {
  forDb(db);
  statusAnswered.add(channelId);
}

export const isStatusAnswered = (db: ChatDb, channelId: string): boolean => {
  forDb(db);
  return statusAnswered.has(channelId);
};

// The same object until the table changes, so a reader re-renders only on a write.
function cached<T>(db: ChatDb, table: DirectoryTable, key: string, load: () => T): T {
  forDb(db);
  let rows = cache.get(table);
  if (!rows) {
    rows = new Map();
    cache.set(table, rows);
  }
  if (!rows.has(key)) rows.set(key, load());
  return rows.get(key) as T;
}

const parse = <T>(row: Record<string, unknown> | undefined): T | null =>
  row ? (JSON.parse(String(row['json'])) as T) : null;

export const readUser = (db: ChatDb, id: string): User | null =>
  cached(db, 'users', id, () => parse<User>(db.read('SELECT json FROM users WHERE id=?', [id])[0]));

export const readChannel = (db: ChatDb, id: string): VisibleChannel | null =>
  cached(db, 'channels', id, () =>
    parse<VisibleChannel>(db.read('SELECT json FROM channels WHERE id=?', [id])[0]),
  );

export const readChannelUserStatus = (db: ChatDb, channelId: string): ChannelUserStatus | null =>
  cached(db, 'channel_user_status', channelId, () =>
    parse<ChannelUserStatus>(
      db.read('SELECT json FROM channel_user_status WHERE channelId=? LIMIT 1', [channelId])[0],
    ),
  );

export const readParticipants = (db: ChatDb, channelId: string): readonly ChannelParticipant[] =>
  cached(db, 'channel_participants', channelId, () =>
    db
      .read('SELECT json FROM channel_participants WHERE channelId=? ORDER BY id', [channelId])
      .map(r => JSON.parse(String(r['json'])) as ChannelParticipant),
  );
