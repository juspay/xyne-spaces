import { chatDbFor } from '../chatDb';
import type { ChatOwner } from '../db/open';
import { recordEvent } from '../perf/timeline';
import { persistFetched, type FetchedChat } from './persistFetched';
import { LATEST_LIMIT } from './spans';

/** How long an open waits for the server's answer while Zero is suspect. */
export const SUSPECT_FETCH_MS = 3_000;

/** Stored chats refreshed per run, and chats asked for in one request. */
export const RECENT_CHATS = 10;

/** Chats filled on a first run, before any chat is stored. */
export const FIRST_RUN_CHATS = 20;

/** Fetches the newest page of each channel, in order; one entry per id. */
export type FetchLatestPages = (channelIds: string[], limit: number) => Promise<unknown[]>;

const STORED_CHANNELS_SQL =
  "SELECT substr(scope, 3) AS id FROM items WHERE scope LIKE 'c:%' GROUP BY scope ORDER BY MAX(createdAt) DESC LIMIT ?";
// A first run has nothing stored: the directory's open chats, most recently active first.
const DIRECTORY_CHANNELS_SQL = `SELECT s.channelId AS id FROM channel_user_status s JOIN channels c ON c.id = s.channelId
  WHERE s.isClosed IS NOT 1 GROUP BY s.channelId
  ORDER BY MAX(json_extract(c.json, '$.channelStats.lastActivityAt')) DESC LIMIT ?`;

/**
 * Brings the most recently active stored channels up to date in SQLite, so a chat
 * opened after a long gap paints its newest messages, not last week's. Our stand-in
 * for Telegram's "updates for all chats": one batched fetch, written like a notification's.
 * With no chat stored (a new install), fills the directory's most recent chats instead, so
 * they open without a skeleton. Returns the rows stored, or null when there was no chat to ask for.
 */
export async function refreshRecentChats(
  owner: ChatOwner,
  fetchLatest: FetchLatestPages,
): Promise<number | null> {
  const db = await chatDbFor(owner)?.catch(() => null);
  if (!db) return null;
  const ids = (sql: string, limit: number): string[] =>
    db.read(sql, [limit]).map(r => String(r['id']));
  const stored = ids(STORED_CHANNELS_SQL, RECENT_CHATS);
  const channelIds = stored.length > 0 ? stored : ids(DIRECTORY_CHANNELS_SQL, FIRST_RUN_CHATS);
  if (channelIds.length === 0) return null;
  let written = 0;
  for (let i = 0; i < channelIds.length; i += RECENT_CHATS) {
    const batch = channelIds.slice(i, i + RECENT_CHATS);
    const fetchedAt = Date.now();
    const pages = await fetchLatest(batch, LATEST_LIMIT);
    if (pages.length !== batch.length) continue;
    for (const [j, channelId] of batch.entries()) {
      const chat = { kind: 'channel' as const, channelId, limit: LATEST_LIMIT };
      written += (await persistFetched(owner, chat, pages[j], fetchedAt)) ?? 0;
    }
  }
  return written;
}

/**
 * Fetches one chat from the server and stores it, for as long as Zero cannot be trusted
 * (see zeroLiveness). `onSettled` runs once: when the answer is stored or has failed, or after
 * SUSPECT_FETCH_MS, so an open never hangs on a dead connection. Returns a cancel.
 */
export function refreshChatWhileSuspect(
  owner: ChatOwner,
  chat: FetchedChat,
  fetchPage: () => Promise<unknown>,
  onSettled: () => void,
): () => void {
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    onSettled();
  };
  const timer = setTimeout(settle, SUSPECT_FETCH_MS);
  const startedAt = Date.now();
  void (async (): Promise<void> => {
    try {
      const fetchedAt = Date.now();
      await persistFetched(owner, chat, await fetchPage(), fetchedAt);
      recordEvent('suspect-fetch', Date.now() - startedAt, { kind: chat.kind, ok: 1 });
    } catch {
      recordEvent('suspect-fetch', Date.now() - startedAt, { kind: chat.kind, ok: 0 });
    }
    settle();
  })();
  return () => {
    settled = true;
    clearTimeout(timer);
  };
}
