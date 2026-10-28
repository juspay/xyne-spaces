import { chatDbFor } from '../chatDb';
import type { ChatOwner } from '../db/open';
import { recordEvent } from '../perf/timeline';
import { persistFetched, type FetchedChat } from './persistFetched';
import { LATEST_LIMIT } from './spans';

/** How long an open waits for the server's answer while Zero is suspect. */
export const SUSPECT_FETCH_MS = 3_000;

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
