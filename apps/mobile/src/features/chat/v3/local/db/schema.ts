// 3: drops spans wrongly recorded from a short live update (see design doc change log).
// 4: adds the outbox.
export const SCHEMA_VERSION = 4;

/**
 * Unsent messages. Unlike every other table this is not a cache: a reset carries its rows
 * over (`open.ts`), so its columns must never change shape without a migration.
 * rowId: the id the message's stored row will have (channel: conversationId, thread: messageId).
 */
export const OUTBOX_COLUMNS = 'messageId, scope, rowId, createdAt, json';

// scope: `c:<channelId>` or `t:<channelId>:<threadId>`; json is the row exactly as the UI consumes it.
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
  `CREATE TABLE channel_state (
    channelId TEXT PRIMARY KEY, lastViewedAt INTEGER, unreadCount INTEGER NOT NULL DEFAULT 0, json TEXT)`,
];
