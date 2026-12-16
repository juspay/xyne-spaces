import type { QueryResultType } from '@rocicorp/zero';
import type { ChannelParticipant, ChannelSection, ChannelUserStatus, User } from '@xyne/shared';
import type { UserPreference } from '@xyne/shared/machines';
import type { VisibleChannel } from '@xyne/shared/hooks';

import type { ChatDb, Row } from '../db/open';

/** A row of the visible-channels query: my status with its channel (and the channel's stats). */
export type VisibleStatusRow = QueryResultType<
  (typeof import('@/src/zero/queries'))['queries']['userVisibleChannelsV2']
>[number];

/** A row of the DM list query: a DM's stats with its channel and latest visible conversation. */
export type DmListRow = QueryResultType<
  (typeof import('@/src/zero/queries'))['queries']['dmChannelsLatestMessagesPaginated']
>[number];

/** An activity as the feed query sends it (see `db/schema.ts` for what a stored one holds). */
export type ActivityRow = QueryResultType<
  (typeof import('@/src/zero/queries'))['queries']['userActivitiesPaginatedV2']
>[number];

/** A row of the Threads list query: my participant row of a thread I follow. */
export type ThreadListRow = QueryResultType<
  (typeof import('@/src/zero/queries'))['queries']['userConversationsPaginatedV2']
>[number];

/** A thread as the thread query sends it (the conversation with its messages), as a preview stores it. */
export type ThreadPreviewRow = Omit<
  NonNullable<
    QueryResultType<(typeof import('@/src/zero/queries'))['queries']['threadConversationV2']>
  >,
  'participants'
>;

/** The backend tables a chat shows around its messages, and the lists (see `db/schema.ts`). */
export type DirectoryTable =
  | 'users'
  | 'channels'
  | 'channel_user_status'
  | 'channel_participants'
  | 'channel_stats'
  | 'activities'
  | 'channel_sections'
  | 'user_preferences'
  | 'conversation_participants'
  | 'conversations'
  | 'query_rows';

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

// A whole table read, kept until the tables it reads change. Rows whose JSON is unchanged keep
// their object, and an unchanged read keeps its array, so the app store re-renders only on a change.
type Whole<T> = { db: ChatDb; version: string; rows: readonly T[]; byJson: Map<string, T> };

function readWhole<T>(
  last: Whole<T> | null,
  db: ChatDb,
  version: string,
  sql: string,
  build: (row: Row) => T,
): Whole<T> {
  if (last?.db === db && last.version === version) return last;
  const kept = last?.db === db ? last.byJson : new Map<string, T>();
  const byJson = new Map<string, T>();
  const rows = db.read(sql).map(r => {
    const key = `${String(r['json'])}\u0000${String(r['channel'] ?? '')}`;
    const row = kept.get(key) ?? build(r);
    byJson.set(key, row);
    return row;
  });
  const same =
    last?.db === db && rows.length === last.rows.length && rows.every((r, i) => r === last.rows[i]);
  return { db, version, rows: same ? last.rows : rows, byJson };
}

let allUsers: Whole<User> | null = null;
let openStatuses: Whole<VisibleStatusRow> | null = null;
let dmList: Whole<DmListRow> | null = null;

/** Every stored user. */
export function readAllUsers(db: ChatDb): readonly User[] {
  allUsers = readWhole(
    allUsers,
    db,
    String(directoryVersion('users')),
    'SELECT json FROM users ORDER BY id',
    r => JSON.parse(String(r['json'])) as User,
  );
  return allUsers.rows;
}

/**
 * My stored open statuses, each with its stored channel, as the visible-channels query sends them
 * (closed and deleted ones left out).
 */
export function readOpenStatuses(db: ChatDb): readonly VisibleStatusRow[] {
  openStatuses = readWhole(
    openStatuses,
    db,
    `${directoryVersion('channel_user_status')}:${directoryVersion('channels')}`,
    `SELECT s.json AS json, c.json AS channel FROM channel_user_status s
      LEFT JOIN channels c ON c.id = s.channelId
      WHERE s.isClosed IS NOT 1 AND json_extract(s.json, '$.isDeleted') IS NOT 1
      ORDER BY s.id`,
    r =>
      ({
        ...(JSON.parse(String(r['json'])) as object),
        ...(r['channel'] ? { channel: JSON.parse(String(r['channel'])) as unknown } : {}),
      }) as VisibleStatusRow,
  );
  return openStatuses.rows;
}

/** The stored DM list, most recent activity first (the DM list query's order). */
export function readDmList(db: ChatDb): readonly DmListRow[] {
  dmList = readWhole(
    dmList,
    db,
    String(directoryVersion('channel_stats')),
    'SELECT json FROM channel_stats ORDER BY lastActivityAt DESC, id DESC',
    r => JSON.parse(String(r['json'])) as DmListRow,
  );
  return dmList.rows;
}

let activityFeed: Whole<ActivityRow> | null = null;
let unreadActivities: Whole<ActivityRow> | null = null;
const NEWEST_FIRST = 'ORDER BY sortAt DESC, id DESC';
const parseActivity = (r: Row): ActivityRow => JSON.parse(String(r['json'])) as ActivityRow;

/** The stored activities a feed page brought, newest first (the feed query's order). */
export function readActivityFeed(db: ChatDb): readonly ActivityRow[] {
  activityFeed = readWhole(
    activityFeed,
    db,
    String(directoryVersion('activities')),
    `SELECT json FROM activities WHERE inFeed = 1 ${NEWEST_FIRST}`,
    parseActivity,
  );
  return activityFeed.rows;
}

/** The stored unread activities, newest first. */
export function readUnreadActivities(db: ChatDb): readonly ActivityRow[] {
  unreadActivities = readWhole(
    unreadActivities,
    db,
    String(directoryVersion('activities')),
    `SELECT json FROM activities WHERE isRead = 0 ${NEWEST_FIRST}`,
    parseActivity,
  );
  return unreadActivities.rows;
}

/** Whether any activity is stored, and whether the stored unread set is whole (see the schema). */
export const activitiesState = (db: ChatDb): { any: boolean; unreadWhole: boolean } =>
  cached(db, 'activities', 'state', () => ({
    any: db.read('SELECT 1 FROM activities LIMIT 1').length > 0,
    unreadWhole: db.read("SELECT 1 FROM meta WHERE key='unreadActivities'").length > 0,
  }));

let sections: Whole<ChannelSection> | null = null;

/** My stored sidebar sections, as the sections query orders them (position, then id). */
export function readChannelSections(db: ChatDb): readonly ChannelSection[] {
  sections = readWhole(
    sections,
    db,
    String(directoryVersion('channel_sections')),
    "SELECT json FROM channel_sections ORDER BY json_extract(json, '$.position'), id",
    r => JSON.parse(String(r['json'])) as ChannelSection,
  );
  return sections.rows;
}

/** My preference row, as the preference query sends it. */
export type PreferenceRow = NonNullable<UserPreference>;

/** My stored preference row, or null. */
export const readUserPreference = (db: ChatDb): PreferenceRow | null =>
  cached(db, 'user_preferences', 'mine', () =>
    parse<PreferenceRow>(db.read('SELECT json FROM user_preferences LIMIT 1')[0]),
  );

let threadList: Whole<ThreadListRow> | null = null;

/** The stored Threads list, latest reply first (the Threads query's order). */
export function readThreadList(db: ChatDb): readonly ThreadListRow[] {
  threadList = readWhole(
    threadList,
    db,
    String(directoryVersion('conversation_participants')),
    'SELECT json FROM conversation_participants ORDER BY lastReplyAt DESC, id DESC',
    r => JSON.parse(String(r['json'])) as ThreadListRow,
  );
  return threadList.rows;
}

/** A thread's stored preview, or null. */
export const readThreadPreview = (db: ChatDb, conversationId: string): ThreadPreviewRow | null =>
  cached(db, 'conversations', conversationId, () =>
    parse<ThreadPreviewRow>(
      db.read('SELECT json FROM conversations WHERE id=?', [conversationId])[0],
    ),
  );
