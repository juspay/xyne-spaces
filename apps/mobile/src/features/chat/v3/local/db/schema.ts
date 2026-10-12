export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = [
  `CREATE TABLE messages (
    id TEXT PRIMARY KEY, channelId TEXT NOT NULL, threadId TEXT,
    createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX messages_by_channel ON messages (channelId, threadId, createdAt, id)`,
  `CREATE TABLE conversations (
    id TEXT PRIMARY KEY, channelId TEXT NOT NULL,
    createdAt INTEGER NOT NULL, lastActivityAt INTEGER NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX conversations_by_channel ON conversations (channelId, createdAt, id)`,
  `CREATE TABLE channel_state (
    channelId TEXT PRIMARY KEY, lastViewedAt INTEGER, unreadCount INTEGER NOT NULL DEFAULT 0, json TEXT)`,
  `CREATE TABLE holes (
    channelId TEXT NOT NULL, threadId TEXT, fromAt INTEGER NOT NULL, toAt INTEGER NOT NULL)`,
];
