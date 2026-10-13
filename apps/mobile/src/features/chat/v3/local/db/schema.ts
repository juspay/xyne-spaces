// 3: drops spans wrongly recorded from a short live update (see design doc change log).
export const SCHEMA_VERSION = 3;

// scope: `c:<channelId>` or `t:<channelId>:<threadId>`; json is the row exactly as the UI consumes it.
export const SCHEMA_SQL = [
  `CREATE TABLE items (
    scope TEXT NOT NULL, id TEXT NOT NULL, createdAt INTEGER NOT NULL, json TEXT NOT NULL,
    PRIMARY KEY (scope, id))`,
  `CREATE INDEX items_by_time ON items (scope, createdAt, id)`,
  // Server-confirmed contiguous spans of a scope; anything outside is a gap.
  `CREATE TABLE ranges (scope TEXT NOT NULL, fromAt INTEGER NOT NULL, toAt INTEGER NOT NULL)`,
  `CREATE INDEX ranges_by_scope ON ranges (scope)`,
  `CREATE TABLE channel_state (
    channelId TEXT PRIMARY KEY, lastViewedAt INTEGER, unreadCount INTEGER NOT NULL DEFAULT 0, json TEXT)`,
];
