import { chatDbFor } from '../chatDb';
import type { ChatOwner } from '../db/open';
import { persistFetched } from './persistFetched';
import { LATEST_LIMIT } from './spans';

/** Stored chats refreshed per run. */
export const RECENT_CHATS = 10;

/** Fetches the newest page of each channel, in order; one entry per id. */
export type FetchLatestPages = (channelIds: string[], limit: number) => Promise<unknown[]>;

/**
 * Brings the most recently active stored channels up to date in SQLite, so a chat
 * opened after a long gap paints its newest messages, not last week's. Our stand-in
 * for Telegram's "updates for all chats": one batched fetch, written like a notification's.
 */
export async function refreshRecentChats(
  owner: ChatOwner,
  fetchLatest: FetchLatestPages,
): Promise<number> {
  const db = await chatDbFor(owner)?.catch(() => null);
  if (!db) return 0;
  const channelIds = db
    .read(
      "SELECT substr(scope, 3) AS id FROM items WHERE scope LIKE 'c:%' GROUP BY scope ORDER BY MAX(createdAt) DESC LIMIT ?",
      [RECENT_CHATS],
    )
    .map(r => String(r['id']));
  if (channelIds.length === 0) return 0;
  const fetchedAt = Date.now();
  const pages = await fetchLatest(channelIds, LATEST_LIMIT);
  if (pages.length !== channelIds.length) return 0;
  let stored = 0;
  for (const [i, channelId] of channelIds.entries()) {
    const chat = { kind: 'channel' as const, channelId, limit: LATEST_LIMIT };
    stored += (await persistFetched(owner, chat, pages[i], fetchedAt)) ?? 0;
  }
  return stored;
}
