import type { ChatDb, Exec, Row as DbRow } from '../db/open';
import { rowOf, serverRowHas, type OpArgs, type ServerRow } from '../ops/kinds';
import { pendingOps } from '../ops/store';
import { pendingActivityReads, withPendingUnreadDrops } from './activities';
import {
  commit,
  deleteIds,
  forget,
  mirrorAnswer,
  newBatch,
  upsert,
  type Batch,
  type RowSpec,
} from './known';
import { isStatusAnswered, markStatusAnswered } from './store';

// A backend row: its primary key plus whatever columns and relations Zero sends.
type Row = { readonly id: string; readonly [column: string]: unknown };
/** A `channel_user_status` row as the visible-channels query sends it, with its channel. */
export type StatusWithChannel = Row & { channelId: string; channel?: Row | null | undefined };

const withoutChannel = ({ channel: _channel, ...status }: StatusWithChannel): Row => status;
const channelsOf = (statuses: readonly StatusWithChannel[]): Row[] =>
  statuses.flatMap(s => (s.channel ? [s.channel] : []));
// A status row is stored with its channel id, by which a chat finds it.
const byChannel = (channelId: (row: Row) => string): RowSpec<Row> => ({
  columns: ['channelId'],
  values: (row: Row): string[] => [channelId(row)],
});
const statusSpec: RowSpec<StatusWithChannel> = {
  ...byChannel(r => String(r['channelId'])),
  shape: withoutChannel,
};

// Stored ids of `sql` that `rows` lacks.
const missing = async (
  exec: Exec,
  sql: string,
  params: unknown[],
  rows: readonly Row[],
): Promise<string[]> => {
  const keep = new Set(rows.map(r => r.id));
  return (await exec(sql, params)).map(r => String(r['id'])).filter(id => !keep.has(id));
};

/**
 * The workspace's users. A live answer is the whole directory (as the store shows it with V3 off):
 * a stored user it lacks is gone and deleted. A cached copy (before the server answers) only fills
 * an empty table, so it never overwrites newer rows nor deletes any.
 */
export async function mirrorUsers(
  db: ChatDb,
  users: readonly Row[],
  isLive: boolean,
): Promise<void> {
  await mirrorAnswer(
    db,
    { key: 'users', rows: users, isLive, table: 'users', live: ['users'] },
    async (exec, batch) => {
      if (isLive) {
        const gone = await missing(exec, 'SELECT id FROM users', [], users);
        await deleteIds(exec, 'users', gone);
        forget(batch, 'users', gone);
      }
      await upsert(exec, db, batch, 'users', users);
    },
  );
}

/**
 * My open channel statuses (the visible-channels query) and their channels. Live, the set is
 * complete for open statuses, so an open status missing from it is gone (left, deleted or
 * closed); a closed one, stored by `mirrorChannelStatus`, is not the set's to remove. A cached
 * copy only fills empty tables. Channels are never deleted (a chat's old name stays readable).
 * Zero's rows as they are: my pending ops are laid over them when read, never stored.
 */
export async function mirrorVisibleChannels(
  db: ChatDb,
  statuses: readonly StatusWithChannel[],
  isLive: boolean,
): Promise<void> {
  await mirrorAnswer(
    db,
    {
      key: 'visible',
      rows: statuses,
      isLive,
      table: 'channel_user_status',
      live: ['channel_user_status', 'channels'],
    },
    async (exec, batch) => {
      if (isLive) {
        // `isClosed` is a generated column: no stored row is parsed to find the open ones.
        const sql = 'SELECT id FROM channel_user_status WHERE isClosed IS NOT 1';
        const gone = await missing(exec, sql, [], statuses);
        await deleteIds(exec, 'channel_user_status', gone);
        forget(batch, 'channel_user_status', gone);
      }
      await upsert(exec, db, batch, 'channel_user_status', statuses, statusSpec);
      await upsert(exec, db, batch, 'channels', channelsOf(statuses));
    },
  );
}

/** One channel's status as the server answers it: the row (closed ones too), or none. */
export async function mirrorChannelStatus(
  db: ChatDb,
  channelId: string,
  status: (Row & { channelId: string }) | null,
): Promise<void> {
  const batch = newBatch();
  await db.write(
    async exec => {
      const sql = 'SELECT id FROM channel_user_status WHERE channelId=?';
      const others = await missing(exec, sql, [channelId], status ? [status] : []);
      await deleteIds(exec, 'channel_user_status', others);
      forget(batch, 'channel_user_status', others);
      if (status) await upsert(exec, db, batch, 'channel_user_status', [status], statusSpec);
    },
    { sync: true },
  );
  // The first answer also turns a missing row from "not known yet" into "not a member".
  if (!isStatusAnswered(db, channelId)) batch.changed.add('channel_user_status');
  markStatusAnswered(db, channelId);
  commit(db, batch);
}

export type ViewedAt = {
  lastViewedAt: number;
  unreadCount: number;
  lastViewedConversationId?: string;
};

// Writes my read position into the stored status; `viewedAt` works it out inside the same write.
async function writeViewed(
  db: ChatDb,
  channelId: string,
  viewedAt: (exec: Exec, status: StatusWithChannel) => Promise<ViewedAt | null>,
): Promise<ViewedAt | null> {
  const batch = newBatch();
  let viewed: ViewedAt | null = null;
  await db.write(
    async exec => {
      const stored = await exec('SELECT json FROM channel_user_status WHERE channelId=? LIMIT 1', [
        channelId,
      ]);
      if (!stored[0]) return;
      const status = JSON.parse(String(stored[0]['json'])) as StatusWithChannel;
      viewed = await viewedAt(exec, status);
      if (!viewed) return;
      await upsert(exec, db, batch, 'channel_user_status', [{ ...status, ...viewed }], statusSpec);
    },
    { sync: true },
  );
  commit(db, batch);
  return viewed;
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
  await writeViewed(db, channelId, async () => ({ ...viewed, unreadCount: 0 }));
}

const BY_OTHERS = "json_extract(json, '$.createdBy') <> ?";
const createdAtOf = (row: DbRow | undefined): number | null =>
  row ? Number(row['createdAt']) : null;
const userIdOf = (status: StatusWithChannel): string =>
  typeof status['userId'] === 'string' ? status['userId'] : '';

/**
 * My read position after marking a message unread, worked out from the stored conversations as
 * the server's mutator does: just before the message's conversation or, for my own message,
 * before the nearest one by someone else (earlier, else later). The count is of the stored
 * conversations by others from there; the server counts a channel's by its activities, so its
 * row, which replaces this one, may differ. Null when the conversation is not stored or nobody
 * else wrote.
 */
function unreadPosition(
  db: ChatDb,
  unread: { channelId: string; conversationId: string },
  me: string,
): ViewedAt | null {
  const scope = `c:${unread.channelId}`;
  const own = db.read(
    "SELECT createdAt, json_extract(json, '$.createdBy') AS createdBy FROM items WHERE scope=? AND id=?",
    [scope, unread.conversationId],
  )[0];
  if (!own || !me) return null;
  const at = Number(own['createdAt']);
  const from =
    own['createdBy'] !== me
      ? at
      : (createdAtOf(
          db.read(
            `SELECT createdAt FROM items WHERE scope=? AND createdAt<? AND ${BY_OTHERS} ORDER BY createdAt DESC LIMIT 1`,
            [scope, at, me],
          )[0],
        ) ??
        createdAtOf(
          db.read(
            `SELECT createdAt FROM items WHERE scope=? AND createdAt>? AND ${BY_OTHERS} ORDER BY createdAt LIMIT 1`,
            [scope, at, me],
          )[0],
        ));
  if (from === null) return null;
  const lastViewedAt = from - 1;
  const counted = db.read(
    `SELECT COUNT(*) AS n FROM items WHERE scope=? AND createdAt>? AND ${BY_OTHERS}`,
    [scope, lastViewedAt, me],
  );
  return {
    lastViewedAt,
    unreadCount: Number(counted[0]?.['n'] ?? 0),
    lastViewedConversationId: unread.conversationId,
  };
}

/**
 * My read position after marking a message unread, before the server's row says so (see
 * `unreadPosition`). Nothing is written, and null returned, when it cannot be worked out.
 */
export function mirrorUnread(
  db: ChatDb,
  unread: { channelId: string; conversationId: string },
): Promise<ViewedAt | null> {
  return writeViewed(db, unread.channelId, async (_exec, status) =>
    unreadPosition(db, unread, userIdOf(status)),
  );
}

type StatusOp = Extract<OpArgs, { kind: 'read' | 'unread' | 'star' | 'close' | 'move' }>;
const STATUS_ROWS = ['read', 'star', 'close', 'move'];
const NO_SECTION = { sectionId: null, sectionPosition: null };

// What a pending op on my status shows, unless the server's row already holds it.
function pendingPatch(db: ChatDb, status: StatusWithChannel, op: StatusOp): object | null {
  if (serverRowHas(status as ServerRow, op)) return null;
  if (op.kind === 'star') return { isStarred: op.starred };
  if (op.kind === 'close') return { isClosed: true };
  if (op.kind === 'unread') return unreadPosition(db, op, userIdOf(status));
  // As `moveToSection` sets it: into a section also unstars.
  if (op.kind === 'move') {
    const { sectionId, position } = op;
    return sectionId ? { sectionId, sectionPosition: position, isStarred: false } : NO_SECTION;
  }
  const conversation = op.conversationId ? { lastViewedConversationId: op.conversationId } : {};
  return { lastViewedAt: op.timestamp, unreadCount: 0, ...conversation };
}

/**
 * My statuses with the status ops made on this phone that the server has not taken yet laid over
 * them (read positions, unread marks, stars, archives, section moves, the channels a pending
 * section delete lets go, and the unread drops of activity reads), so a refresh of Zero's copy
 * (offline, or before the op lands) does not undo them in the list. Only ever applied when
 * reading: the drops subtract, so an overlaid row must never be stored.
 */
export function withPendingStatusOps<T extends StatusWithChannel>(db: ChatDb, statuses: T[]): T[] {
  // Ops on one row (`read:`, `star:`, `close:`, `move:` a channel) are sent in order: the last one
  // is where it ends. A star and a move are laid in the order they were made.
  const last = new Map<string, { op: StatusOp; at: number }>();
  const removed = new Set<string>();
  pendingOps(db).forEach(({ args }, at) => {
    if (args.kind === 'sectionRemove') removed.add(args.sectionId);
    const row = rowOf(args);
    if (STATUS_ROWS.includes(row.split(':')[0] ?? '')) last.set(row, { op: args as StatusOp, at });
  });
  // A pending mark-as-read of activities takes them off their channels' unread counts too.
  const drops = pendingActivityReads(db);
  const shown = statuses.map(status => {
    if (last.size === 0 && removed.size === 0) return status;
    const ops = STATUS_ROWS.map(row => last.get(`${row}:${status.channelId}`))
      .filter(found => found !== undefined)
      .sort((a, b) => a.at - b.at);
    const next = ops.reduce((row, { op }) => {
      const patch = pendingPatch(db, status, op);
      return patch ? { ...row, ...patch } : row;
    }, status);
    // The section's delete lets its channels go back to the Channels group, as its mutator does.
    const section = next['sectionId'];
    return typeof section === 'string' && removed.has(section) ? { ...next, ...NO_SECTION } : next;
  });
  return withPendingUnreadDrops(shown.some((s, i) => s !== statuses[i]) ? shown : statuses, drops);
}

/** A channel's members: the server's answer is the whole set. */
export async function mirrorParticipants(
  db: ChatDb,
  channelId: string,
  participants: readonly Row[],
): Promise<void> {
  const batch = newBatch();
  await db.write(exec => writeParticipantsIn(exec, db, batch, channelId, participants), {
    sync: participants.length <= 1000,
  });
  commit(db, batch);
}

/** Inside a write: the channel's whole set of members (a stored one it lacks is deleted). */
export async function writeParticipantsIn(
  exec: Exec,
  db: ChatDb,
  batch: Batch,
  channelId: string,
  participants: readonly Row[],
): Promise<void> {
  const sql = 'SELECT id FROM channel_participants WHERE channelId=?';
  const gone = await missing(exec, sql, [channelId], participants);
  await deleteIds(exec, 'channel_participants', gone);
  forget(batch, 'channel_participants', gone);
  await upsert(
    exec,
    db,
    batch,
    'channel_participants',
    participants,
    byChannel(() => channelId),
  );
}
