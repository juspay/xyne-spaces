import { chatDbFor } from '../chatDb';
import type { ChatOwner } from '../db/open';
import { answeredAfter, markAnswered } from '../scope';
import { persistWindow } from './persistWindow';
import { confirmedSpan, wholeSpan } from './spans';

export type FetchedChat =
  | { kind: 'channel'; channelId: string; limit: number }
  | {
      kind: 'page';
      channelId: string;
      from: number;
      limit: number;
      /** Below `from` (the default) or above it, like a screen's older or newer request. */
      direction?: 'older' | 'newer';
    }
  | { kind: 'thread'; channelId: string; threadId: string };

/**
 * Writes a chat fetched outside a chat screen (a notification) into SQLite.
 * A `page` is the page below `from` (or above it, for a newer one), like a screen's page request.
 * A one-shot server answer, so it confirms spans like a page's first answer.
 * Spans end at `fetchedAt` or the newest row fetched, whichever is later: a row that arrived
 * after the fetch is not missing, and the server's clock may be ahead of ours.
 * An empty answer is not stored: it may come from a lagging replica, and it must not erase
 * rows that live sync stored.
 * Skipped when a newer server answer for the chat was already taken (live sync, or a later
 * fetch): this copy may predate an edit, and the newer source already holds everything. Not for
 * a `page`: it lies away from the newest rows, which a newer answer for them does not cover,
 * and it marks no answer either.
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
  const messages =
    chat.kind === 'thread'
      ? ((Array.isArray(data) ? data[0] : data) as { messages?: unknown } | null)?.messages
      : data;
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  if (chat.kind !== 'page') {
    if (answeredAfter(scope, fetchedAt)) return 0;
    markAnswered(scope, fetchedAt);
  }
  const at = (messages as { createdAt?: unknown }[])
    .map(r => Number(r.createdAt))
    .filter(Number.isFinite);
  const span =
    chat.kind === 'thread'
      ? wholeSpan(at, fetchedAt)
      : chat.kind === 'page'
        ? confirmedSpan(chat.direction ?? 'older', at, chat.limit, chat.from, fetchedAt, true)
        : confirmedSpan('latest', at, chat.limit, 0, fetchedAt, true);
  return (await persistWindow(db, scope, messages, span, fetchedAt)).written;
}
