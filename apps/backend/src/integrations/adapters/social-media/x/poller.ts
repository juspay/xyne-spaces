/**
 * X polling: fills what the activity stream missed (it has no replay on self-serve) and powers the
 * desk's manual sync. Everything polled maps to the same externalIds as the stream, so overlap
 * with streamed items is deduplicated by ingest.
 *
 * Budgets (X limits per user, per 15 min): mentions 300, DM events 15 — so every run is capped and
 * reports whether it covered its whole window; an incomplete run must not advance the cursor. Pages
 * are only followed while the window is not covered, so a normal run reads one.
 */
import type { ExternalSource } from '@prisma/client';
import { logger } from '@/utils/logger';
import { isXCreditsDepleted, XApiError, xApiClient, type XApiClient } from './client';
import { fromPolledDms, fromPolledPosts } from './normalizer';
import { parseXCredentials, xchatAccountFor, xTokenService, type XTokenService } from './tokenService';
import type { XInboundItem, XPost, XUser } from './types';
import { xchatService, type XChatService } from './xchat';

const TAG = '[XPoller]';

export const X_POLL_LIMITS = {
  mentionPages: 8, // × 100: X serves no more than the 800 most recent mentions
  dmPages: 8, // × 100; DM events allow 15 calls / 15 min per user
  chatConversations: 30, // at least one events call each
  chatEventPages: 4, // × 50, per conversation
  /** Consecutive conversations with nothing in the window before the scan stops. */
  chatQuietStop: 3,
} as const;

export interface XPollWindow {
  start: Date;
  end?: Date;
}

/** The three independent things a poll reads. */
export type XPollPart = 'mentions' | 'dms' | 'chats';
export const X_POLL_PARTS: readonly XPollPart[] = ['mentions', 'dms', 'chats'];

export interface XPollResult {
  items: XInboundItem[];
  /** False when a cap stopped a run before it reached the window start, or a part failed. */
  complete: boolean;
  /** Parts that errored: worth retrying (only these), unlike a cap. */
  failedParts?: XPollPart[];
  /** Why parts failed: the error that says most about when to retry (see retryRelevantError). */
  error?: unknown;
}

type XChatEvent = NonNullable<Awaited<ReturnType<XApiClient['getChatEvents']>>['data']>[number];

const inWindow = (at: Date, w: XPollWindow) => at >= w.start && (!w.end || at <= w.end);

/** When an item happened on X (0 if unknown, so it sorts first and cannot create a later ticket). */
export function xItemTime(item: XInboundItem): number {
  if (item.kind === 'post') return item.post.created_at ? Date.parse(item.post.created_at) : 0;
  if (item.kind === 'dm') return item.createdAt.getTime();
  return Number(item.payload.created_at_msec) || 0;
}

/**
 * X returns every timeline newest first. Ingesting oldest first means a new conversation's ticket is
 * created by its real first message, so the ticket's date and SLA start there.
 */
export const sortOldestFirst = (items: XInboundItem[]): XInboundItem[] =>
  [...items].sort((a, b) => xItemTime(a) - xItemTime(b));

/** The poll part that reads this kind of item, so a failed ingest retries only that part. */
export function xPollPartOf(item: XInboundItem): XPollPart {
  if (item.kind === 'post') return 'mentions';
  // Polled XChat messages arrive decrypted, as DMs marked 'xchat'; streamed ones as kind 'xchat'.
  return item.kind === 'dm' && item.channel !== 'xchat' ? 'dms' : 'chats';
}

/** Of several part errors: out of credits first, then the longest wait X asked for, else the first. */
function retryRelevantError(failures: unknown[]): unknown {
  const wait = (e: unknown) => (e instanceof XApiError ? (e.retryAfterMs ?? 0) : 0);
  return failures.find(isXCreditsDepleted) ?? [...failures].sort((a, b) => wait(b) - wait(a))[0];
}

/**
 * `end_time` for the mentions query, so only the window's posts are read (and billed). X rejects an
 * end_time less than 10 s before the request; a window ending later is filtered after the fetch.
 */
const X_MIN_END_TIME_AGE_MS = 15_000;
function mentionsEndTime(window: XPollWindow, now = Date.now()): string | undefined {
  return window.end && window.end.getTime() <= now - X_MIN_END_TIME_AGE_MS ? window.end.toISOString() : undefined;
}

export class XPoller {
  constructor(
    private readonly client: XApiClient = xApiClient,
    private readonly tokens: XTokenService = xTokenService,
    private readonly xchat: XChatService = xchatService,
  ) {}

  /**
   * Reads `parts` (default: all three) for the window. Each part keeps what it fetched even if
   * another fails (e.g. the DM endpoint's 15-per-15-min limit returns 429); failed parts are
   * reported so a retry can re-run just those. Throws only when every requested part failed.
   */
  async poll(source: ExternalSource, window: XPollWindow, parts: readonly XPollPart[] = X_POLL_PARTS): Promise<XPollResult> {
    const creds = parseXCredentials(source.credentials);
    const read = (part: XPollPart) =>
      part === 'mentions'
        ? this.mentions(source, creds.xUserId, window)
        : part === 'dms'
          ? this.dms(source, creds.xUserId, window)
          : this.chats(source, creds.xUserId, window);
    const settled = await Promise.allSettled(parts.map(read));
    const done: XPollResult[] = [];
    const failedParts: XPollPart[] = [];
    const failures: unknown[] = [];
    settled.forEach((outcome, i) => {
      if (outcome.status === 'fulfilled') {
        done.push(outcome.value);
        return;
      }
      failedParts.push(parts[i]);
      failures.push(outcome.reason);
      logger.warn(`${TAG} Poll part failed`, { sourceId: source.id, part: parts[i], error: String(outcome.reason) });
    });
    // Nothing worked at all: surface it rather than report an empty, "successful" sync.
    if (done.length === 0) throw retryRelevantError(failures);
    const result: XPollResult = {
      items: sortOldestFirst(done.flatMap((p) => p.items)),
      complete: failedParts.length === 0 && done.every((p) => p.complete),
      failedParts,
      ...(failures.length > 0 && { error: retryRelevantError(failures) }),
    };
    logger.info(`${TAG} Polled`, {
      sourceId: source.id,
      start: window.start.toISOString(),
      items: result.items.length,
      complete: result.complete,
    });
    return result;
  }

  /** Mentions timeline (includes replies to the brand), oldest page last. */
  private async mentions(source: ExternalSource, xUserId: string, window: XPollWindow): Promise<XPollResult> {
    const posts: XPost[] = [];
    const users: XUser[] = [];
    let token: string | undefined;
    for (let page = 0; page < X_POLL_LIMITS.mentionPages; page++) {
      const res = await this.tokens.withUserToken(source, (t) =>
        this.client.getMentions(t, xUserId, {
          startTime: window.start.toISOString(),
          endTime: mentionsEndTime(window),
          paginationToken: token,
        }),
      );
      posts.push(...(res.data ?? []));
      users.push(...(res.includes?.users ?? []));
      token = res.meta.next_token;
      if (!token) break;
    }
    const items = fromPolledPosts(
      posts.filter((p) => !p.created_at || inWindow(new Date(p.created_at), window)),
      users,
      xUserId,
    );
    return { items, complete: !token };
  }

  /** Legacy DMs: newest first with no time filter, so page until past the window start. */
  private async dms(source: ExternalSource, xUserId: string, window: XPollWindow): Promise<XPollResult> {
    const items: XInboundItem[] = [];
    let token: string | undefined;
    for (let page = 0; page < X_POLL_LIMITS.dmPages; page++) {
      const res = await this.tokens.withUserToken(source, (t) => this.client.getDmEvents(t, { paginationToken: token }));
      const events = res.data ?? [];
      const fresh = events.filter((e) => e.created_at && inWindow(new Date(e.created_at), window));
      items.push(...fromPolledDms(fresh, res.includes?.users, xUserId));
      const oldest = events[events.length - 1]?.created_at;
      token = res.meta.next_token;
      if (!token || (oldest && new Date(oldest) < window.start)) return { items, complete: true };
    }
    return { items, complete: false };
  }

  /**
   * XChat: conversations, then each conversation's newest events. Event timestamps and senders are
   * not encrypted, so only new customer messages (plus the key changes) are decrypted. Skipped
   * when XChat is not enabled for the source — the stream still records those as placeholders.
   */
  private async chats(source: ExternalSource, xUserId: string, window: XPollWindow): Promise<XPollResult> {
    const account = xchatAccountFor(source, this.tokens);
    if (!account) return { items: [], complete: true };

    const conversations = await this.tokens.withUserToken(source, (t) =>
      this.client.listChatConversations(t, { maxResults: X_POLL_LIMITS.chatConversations }),
    );
    const items: XInboundItem[] = [];
    let quiet = 0;
    let reachedEnd = !conversations.meta?.has_more;
    let truncated = false;
    for (const conversation of conversations.data ?? []) {
      if (conversation.type !== 'direct') continue;
      const { events, keyEvents, covered } = await this.chatEvents(source, conversation.id, window);
      if (!covered) truncated = true;
      const fresh = events.filter(
        (e) => e.encoded_event && e.sender_id !== xUserId && e.created_at && inWindow(new Date(e.created_at), window),
      );
      // Conversations come most recently active first. One whose newest event is before the window
      // is quiet; one with only newer events (a late retry reads a past window) says nothing about
      // the conversations after it.
      const newest = events[0]?.created_at;
      if (!newest || new Date(newest) < window.start) {
        if (++quiet >= X_POLL_LIMITS.chatQuietStop) {
          reachedEnd = true;
          break;
        }
        continue;
      }
      quiet = 0;
      if (fresh.length === 0) continue;
      const { messages } = await this.xchat.decrypt(account, [
        ...keyEvents,
        ...fresh.map((e) => e.encoded_event as string),
      ]);
      items.push(
        ...messages.map((m) => ({
          kind: 'dm' as const,
          id: m.id,
          conversationId: m.conversationId,
          senderId: m.senderId,
          text: m.text,
          createdAt: m.createdAt,
          channel: 'xchat' as const,
        })),
      );
    }
    return { items, complete: reachedEnd && !truncated };
  }

  /** A conversation's events, newest first, back to the window start (or the page cap: not covered). */
  private async chatEvents(source: ExternalSource, conversationId: string, window: XPollWindow) {
    const events: XChatEvent[] = [];
    const keyEvents = new Set<string>();
    let token: string | undefined;
    for (let i = 0; i < X_POLL_LIMITS.chatEventPages; i++) {
      const page = await this.tokens.withUserToken(source, (t) =>
        this.client.getChatEvents(t, conversationId, { maxResults: 50, paginationToken: token }),
      );
      events.push(...(page.data ?? []));
      page.meta?.conversation_key_events?.forEach((e) => keyEvents.add(e));
      token = page.meta?.next_token;
      const oldest = events[events.length - 1]?.created_at;
      if (!token || (oldest && new Date(oldest) < window.start)) return { events, keyEvents, covered: true };
    }
    return { events, keyEvents, covered: false };
  }
}

export const xPoller = new XPoller();
