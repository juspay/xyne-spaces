/**
 * Tables, and what each holds:
 * - items: the backend's rows as Zero sends them, decrypted. A channel scope holds
 *   `conversations` rows (id = conversationId), a thread scope `messages` rows (id = messageId).
 * - ranges: sync bookkeeping, the server-confirmed spans of a scope (Telegram's message holes).
 * - outbox: my unsent messages (Signal's outbox). Not a cache: a rebuild carries it over.
 * Anything else (read state, lists, drafts) stays on Zero; no table here duplicates one.
 *
 * Versions: 3 dropped spans wrongly recorded from a short live update; 4 added the outbox;
 * 5 dropped the unused channel_state.
 */
export const SCHEMA_VERSION = 5;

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
];

/**
 * Steps that bring a file up one version, keyed by the version they start from. A schema
 * change bumps SCHEMA_VERSION, changes SCHEMA_SQL and adds its step here; a test checks that a
 * migrated file matches a new one. Released steps are never edited.
 */
export const MIGRATIONS: ReadonlyMap<number, readonly string[]> = new Map([
  [4, ['DROP TABLE channel_state']],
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
