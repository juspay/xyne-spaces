import type { ChatDb, Exec } from '../db/open';
import {
  directoryChanged,
  isStatusAnswered,
  markLive,
  markStatusAnswered,
  type DirectoryTable,
} from './store';

// A backend row: its primary key plus whatever columns and relations Zero sends.
type Row = { readonly id: string; readonly [column: string]: unknown };
/** A `channel_user_status` row as the visible-channels query sends it, with its channel. */
export type StatusWithChannel = Row & { channelId: string; channel?: Row | null | undefined };

const CHUNK = 500;

// Writes the rows whose JSON differs from the stored one; returns how many it wrote.
async function upsert(
  exec: Exec,
  table: DirectoryTable,
  rows: readonly Row[],
  channelIdOf?: (row: Row) => string,
): Promise<number> {
  const stored = new Map<string, string>();
  for (let i = 0; i < rows.length; i += CHUNK) {
    const ids = rows.slice(i, i + CHUNK).map(r => r.id);
    const found = await exec(
      `SELECT id, json FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    found.forEach(r => stored.set(String(r['id']), String(r['json'])));
  }
  let written = 0;
  for (const row of rows) {
    const json = JSON.stringify(row);
    if (stored.get(row.id) === json) continue;
    await (channelIdOf
      ? exec(`INSERT OR REPLACE INTO ${table} (id, channelId, json) VALUES (?,?,?)`, [
          row.id,
          channelIdOf(row),
          json,
        ])
      : exec(`INSERT OR REPLACE INTO ${table} (id, json) VALUES (?,?)`, [row.id, json]));
    written += 1;
  }
  return written;
}

const isEmpty = async (exec: Exec, table: DirectoryTable): Promise<boolean> =>
  (await exec(`SELECT 1 FROM ${table} LIMIT 1`)).length === 0;

const withoutChannel = ({ channel: _channel, ...status }: StatusWithChannel): Row => status;
const channelsOf = (statuses: readonly StatusWithChannel[]): Row[] =>
  statuses.flatMap(s => (s.channel ? [s.channel] : []));

/**
 * The workspace's users. Live: written as they change. A cached copy (before the server
 * answers) only seeds an empty table, so it never overwrites newer rows. Users are never deleted:
 * someone who left still names their old messages.
 */
export async function mirrorUsers(
  db: ChatDb,
  users: readonly Row[],
  isLive: boolean,
): Promise<void> {
  const written = await db.write(async exec =>
    isLive || (await isEmpty(exec, 'users')) ? upsert(exec, 'users', users) : 0,
  );
  if (written > 0) directoryChanged(db, 'users');
  if (isLive) markLive(db, 'users');
}

/**
 * My open channel statuses (the visible-channels query) and their channels. Live, the set is
 * complete for open statuses, so an open status missing from it is gone (left, deleted or
 * closed); a closed one, stored by `mirrorChannelStatus`, is not the set's to remove. A cached
 * copy only seeds empty tables. Channels are never deleted (a chat's old name stays readable).
 */
export async function mirrorVisibleChannels(
  db: ChatDb,
  statuses: readonly StatusWithChannel[],
  isLive: boolean,
): Promise<void> {
  const [statusRows, channelRows] = await db.write(async exec => {
    if (!isLive && !(await isEmpty(exec, 'channel_user_status'))) return [0, 0];
    const keep = new Set(statuses.map(s => s.id));
    let removed = 0;
    if (isLive) {
      for (const r of await exec('SELECT id, json FROM channel_user_status')) {
        const id = String(r['id']);
        const closed = (JSON.parse(String(r['json'])) as { isClosed?: boolean }).isClosed;
        if (!keep.has(id) && !closed) {
          await exec('DELETE FROM channel_user_status WHERE id=?', [id]);
          removed += 1;
        }
      }
    }
    const status = await upsert(
      exec,
      'channel_user_status',
      statuses.map(withoutChannel),
      r => (r as StatusWithChannel).channelId,
    );
    return [removed + status, await upsert(exec, 'channels', channelsOf(statuses))];
  });
  if (statusRows > 0) directoryChanged(db, 'channel_user_status');
  if (channelRows > 0) directoryChanged(db, 'channels');
  if (isLive) {
    markLive(db, 'channel_user_status');
    markLive(db, 'channels');
  }
}

/** One channel's status as the server answers it: the row (closed ones too), or none. */
export async function mirrorChannelStatus(
  db: ChatDb,
  channelId: string,
  status: (Row & { channelId: string }) | null,
): Promise<void> {
  const written = await db.write(async exec => {
    const others = await exec(
      'SELECT id FROM channel_user_status WHERE channelId=? AND id IS NOT ?',
      [channelId, status?.id ?? null],
    );
    if (others.length > 0) {
      await exec('DELETE FROM channel_user_status WHERE channelId=? AND id IS NOT ?', [
        channelId,
        status?.id ?? null,
      ]);
    }
    return (
      others.length +
      (status ? await upsert(exec, 'channel_user_status', [status], () => channelId) : 0)
    );
  });
  // The first answer also turns a missing row from "not known yet" into "not a member".
  const first = !isStatusAnswered(db, channelId);
  markStatusAnswered(db, channelId);
  if (written > 0 || first) directoryChanged(db, 'channel_user_status');
}

/**
 * My read position after leaving a chat, before the server's row says so: the stored status
 * shows the channel read, so the next open and the list agree. The server's row replaces it.
 */
export async function mirrorViewed(
  db: ChatDb,
  channelId: string,
  viewed: { lastViewedAt: number; lastViewedConversationId?: string },
): Promise<void> {
  const written = await db.write(async exec => {
    const stored = await exec('SELECT json FROM channel_user_status WHERE channelId=?', [
      channelId,
    ]);
    const rows = stored.map(r => ({
      ...(JSON.parse(String(r['json'])) as StatusWithChannel),
      ...viewed,
      unreadCount: 0,
    }));
    return upsert(exec, 'channel_user_status', rows, () => channelId);
  });
  if (written > 0) directoryChanged(db, 'channel_user_status');
}

/** A channel's members: the server's answer is the whole set. */
export async function mirrorParticipants(
  db: ChatDb,
  channelId: string,
  participants: readonly Row[],
): Promise<void> {
  const written = await db.write(async exec => {
    const keep = new Set(participants.map(p => p.id));
    let removed = 0;
    for (const r of await exec('SELECT id FROM channel_participants WHERE channelId=?', [
      channelId,
    ])) {
      if (keep.has(String(r['id']))) continue;
      await exec('DELETE FROM channel_participants WHERE id=?', [r['id']]);
      removed += 1;
    }
    return removed + (await upsert(exec, 'channel_participants', participants, () => channelId));
  });
  if (written > 0) directoryChanged(db, 'channel_participants');
}
