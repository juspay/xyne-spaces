import { chatDbFor } from '../chatDb';
import type { ChatOwner } from '../db/open';
import { answeredAfter, markAnswered } from '../scope';
import { persistWindow } from './persistWindow';
import { confirmedSpan } from './spans';

export type FetchedChat =
  | { kind: 'channel'; channelId: string; limit: number }
  | { kind: 'thread'; channelId: string; threadId: string };

/**
 * Writes a chat fetched outside a chat screen (a notification) into SQLite.
 * A one-shot server answer, so it confirms spans like a page's first answer.
 * Spans end at `fetchedAt`: a row that arrived after the fetch is not missing.
 * Skipped when a newer server answer for the chat was already taken (live sync, or a later
 * fetch): this copy may predate an edit, and the newer source already holds everything.
 * Returns the rows stored, or null when the owner's database is not available.
 */
export async function persistFetched(
  owner: ChatOwner,
  chat: FetchedChat,
  data: unknown,
  fetchedAt: number,
): Promise<number | null> {
  const db = await chatDbFor(owner)?.catch(() => null);
  if (!db) return null;
  const scope =
    chat.kind === 'thread' ? `t:${chat.channelId}:${chat.threadId}` : `c:${chat.channelId}`;
  if (answeredAfter(scope, fetchedAt)) return 0;
  markAnswered(scope, fetchedAt);
  if (chat.kind === 'thread') {
    const thread = (Array.isArray(data) ? data[0] : data) as { messages?: unknown } | null;
    if (!Array.isArray(thread?.messages)) return 0;
    return (await persistWindow(db, scope, thread.messages, { fromAt: 0, toAt: fetchedAt }))
      .written;
  }
  if (!Array.isArray(data)) return 0;
  const at = (data as { createdAt?: unknown }[]).map(r => Number(r.createdAt));
  const span = confirmedSpan('latest', at, chat.limit, 0, fetchedAt, true);
  return (await persistWindow(db, scope, data, span)).written;
}
