/**
 * Tables, and what each holds:
 * - items: the backend's rows as Zero sends them, decrypted. A channel scope holds
 *   `conversations` rows (id = conversationId), a thread scope `messages` rows (id = messageId).
 * - ranges: sync bookkeeping, the server-confirmed spans of a scope (Telegram's message holes).
 * - outbox: my unsent messages (Signal's outbox). Not a cache: a rebuild carries it over.
 * - ops: my edits, reactions and deletes the server has not confirmed. Like the outbox, a
 *   rebuild carries it over. `json` holds the args and the rows the op changed (to undo it).
 * - users, channels, channel_user_status, channel_participants: the backend tables of the same
 *   name (primary key `id`), each row as Zero sends it, for what a chat shows around its
 *   messages: names, avatars, the channel, membership, members.
 * - meta: facts about the file itself; `rowFormat` is the Zero row shape its rows were stored in.
 * Every table names its backend source; anything else stays on Zero.
 *
 * Versions: 3 dropped spans wrongly recorded from a short live update; 4 added the outbox;
 * 5 dropped the unused channel_state; 6 added the directory tables; 7 added the indexed
 * `items.messageId` and `channel_user_status.isClosed` generated columns; 8 added ops; 9 added meta.
 */
export const SCHEMA_VERSION = 9;

// Also migration step 5, so frozen: a later change to these tables is a new step.
const DIRECTORY_SQL = [
  `CREATE TABLE users (id TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE channels (id TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE channel_user_status (id TEXT PRIMARY KEY, channelId TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX channel_user_status_by_channel ON channel_user_status (channelId)`,
  `CREATE TABLE channel_participants (id TEXT PRIMARY KEY, channelId TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX channel_participants_by_channel ON channel_participants (channelId)`,
];

// Generated (virtual) columns are computed from `json`, so every writer of a row keeps them right
// and an index over them backfills itself. messageId is the message a row stands for: a channel
// row's initial message, a thread row's own id. Also migration step 6, so frozen.
const INDEXED_SQL = [
  `ALTER TABLE items ADD COLUMN messageId TEXT GENERATED ALWAYS AS
    (CASE WHEN substr(scope, 1, 2) = 't:' THEN id ELSE json_extract(json, '$.initialMessageId') END) VIRTUAL`,
  `CREATE INDEX items_by_message ON items (messageId, scope)`,
  `ALTER TABLE channel_user_status ADD COLUMN isClosed INTEGER GENERATED ALWAYS AS
    (json_extract(json, '$.isClosed')) VIRTUAL`,
];

// Also migration step 7, so frozen. rowId: the message the op changes; scope: its channel's
// `c:<channelId>` ('' when the op did not name the channel).
const OPS_SQL = [
  `CREATE TABLE ops (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, rowId TEXT NOT NULL, kind TEXT NOT NULL,
    state TEXT NOT NULL, createdAt INTEGER NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX ops_by_row ON ops (rowId, createdAt)`,
];

// Also migration step 8, so frozen.
const META_SQL = [`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`];

export const OPS_COLUMNS = 'id, scope, rowId, kind, state, createdAt, json';

// rowId: the id the message's stored row will have (channel: conversationId, thread: messageId).
export const OUTBOX_COLUMNS = 'messageId, scope, rowId, createdAt, json';

// scope: `c:<channelId>` or `t:<channelId>:<threadId>`; json is the row exactly as the UI consumes it.
/** Creates the current schema in a new file. */
export const SCHEMA_SQL = [
  `CREATE TABLE items (
    scope TEXT NOT NULL, id TEXT NOT NULL, createdAt INTEGER NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (scope, id))`,
  `CREATE INDEX items_by_time ON items (scope, createdAt, id)`,
  // Server-confirmed contiguous spans of a scope; anything outside is a gap.
  `CREATE TABLE ranges (scope TEXT NOT NULL, fromAt INTEGER NOT NULL, toAt INTEGER NOT NULL)`,
  `CREATE INDEX ranges_by_scope ON ranges (scope)`,
  `CREATE TABLE outbox (
    messageId TEXT PRIMARY KEY, scope TEXT NOT NULL, rowId TEXT NOT NULL,
    createdAt INTEGER NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX outbox_by_row ON outbox (scope, rowId)`,
  ...DIRECTORY_SQL,
  ...INDEXED_SQL,
  ...OPS_SQL,
  ...META_SQL,
];

/**
 * Steps that bring a file up one version, keyed by the version they start from. A schema
 * change bumps SCHEMA_VERSION, changes SCHEMA_SQL and adds its step here; a test checks that a
 * migrated file matches a new one. Released steps are never edited.
 */
export const MIGRATIONS: ReadonlyMap<number, readonly string[]> = new Map([
  [4, ['DROP TABLE channel_state']],
  [5, DIRECTORY_SQL],
  [6, INDEXED_SQL],
  [7, OPS_SQL],
  [8, META_SQL],
]);

/** Every step from `from` to the current version, or null when a file must be rebuilt instead. */
export function migrationSteps(from: number): string[] | null {
  if (from <= 0 || from >= SCHEMA_VERSION) return null;
  const steps: string[] = [];
  for (let v = from; v < SCHEMA_VERSION; v += 1) {
    const step = MIGRATIONS.get(v);
    if (!step) return null;
    steps.push(...step);
  }
  return steps;
}
