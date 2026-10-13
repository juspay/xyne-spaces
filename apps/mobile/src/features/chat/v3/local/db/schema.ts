/**
 * Tables, and what each holds:
 * - items: the backend's rows as Zero sends them, decrypted. A channel scope holds
 *   `conversations` rows (id = conversationId), a thread scope `messages` rows (id = messageId).
 * - ranges: sync bookkeeping, the server-confirmed spans of a scope (Telegram's message holes).
 * - outbox: my unsent messages (Signal's outbox). Not a cache: a rebuild carries it over.
 * - users, channels, channel_user_status, channel_participants: the backend tables of the same
 *   name (primary key `id`), each row as Zero sends it, for what a chat shows around its
 *   messages: names, avatars, the channel, membership, members.
 * Every table names its backend source; anything else stays on Zero.
 *
 * Versions: 3 dropped spans wrongly recorded from a short live update; 4 added the outbox;
 * 5 dropped the unused channel_state; 6 added the directory tables.
 */
export const SCHEMA_VERSION = 6;

// Also migration step 5, so frozen: a later change to these tables is a new step.
const DIRECTORY_SQL = [
  `CREATE TABLE users (id TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE channels (id TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE channel_user_status (id TEXT PRIMARY KEY, channelId TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX channel_user_status_by_channel ON channel_user_status (channelId)`,
  `CREATE TABLE channel_participants (id TEXT PRIMARY KEY, channelId TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX channel_participants_by_channel ON channel_participants (channelId)`,
];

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
];

/**
 * Steps that bring a file up one version, keyed by the version they start from. A schema
 * change bumps SCHEMA_VERSION, changes SCHEMA_SQL and adds its step here; a test checks that a
 * migrated file matches a new one. Released steps are never edited.
 */
export const MIGRATIONS: ReadonlyMap<number, readonly string[]> = new Map([
  [4, ['DROP TABLE channel_state']],
  [5, DIRECTORY_SQL],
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
