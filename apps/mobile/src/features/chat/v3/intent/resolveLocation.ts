import { isJumpEntry } from './entryPoint';
import {
  asRecord,
  newestSnapshotCreatedAt,
  parentMessageIdOf,
  positive,
  snapshotCreatedAt,
  str,
  ticketIdOf,
} from './locationFields';
import { err, ok, type OpenIntent, type OpenSurface, type Result } from './openIntent.types';
import {
  isStaleUnreadBoundary,
  type ResolvedAnchor,
  type ResolvedLocation,
  type UnreadBoundary,
} from './resolvedLocation';
import type { OpenFailure } from '../types/openFailure';

export type ChannelStatusSnapshot = {
  lastViewedAt?: number;
  lastViewedConversationId?: string;
};

export type ResolveLocationDeps = {
  snapshotRows: readonly unknown[];
  readCachedTicketId: (ids: { channelId: string; threadId: string }) => string | null;
  runMessage: (messageId: string) => Promise<unknown>;
  runConversation: (conversationId: string) => Promise<unknown>;
  readChannelStatus: (channelId: string) => ChannelStatusSnapshot | null;
  /** The stored conversation row: it carries the ticket of a ticket thread (v3 fills no other cache). */
  readStoredConversation?: (
    channelId: string,
    conversationId: string,
  ) => Record<string, unknown> | null;
  /** How long a notification open waits for its message before it lands at the newest. */
  tailFallbackMs?: number;
  /**
   * The message of a notification open that landed at the newest arrived afterwards (within
   * `LATE_REANCHOR_MS` of the open), with the location it names. The caller decides whether the
   * open may still move.
   */
  onLateMessage?: (location: ResolvedLocation) => void;
  now?: () => number;
  budgetMs?: number;
};

/** List-tap cursor only. Live lastViewedAt never rewrites `at`. */
const unreadBoundaryOf = (
  intent: OpenIntent,
  status: ChannelStatusSnapshot | null,
  newestKnown: number,
): UnreadBoundary | null => {
  const hinted = intent.hint.unreadBoundaryAt;
  if (hinted === undefined || isStaleUnreadBoundary(intent.hint, newestKnown)) {
    return null;
  }
  const conversationId =
    intent.hint.unreadBoundaryConversationId ?? status?.lastViewedConversationId;
  return conversationId ? { at: hinted, conversationId } : { at: hinted };
};

const threadSurface = (
  channelId: string,
  threadId: string,
  ticketId: string | null,
): OpenSurface =>
  ticketId
    ? { kind: 'ticket-thread', channelId, threadId, ticketId }
    : { kind: 'thread', channelId, threadId };

const locationOf = (
  intent: OpenIntent,
  surface: OpenSurface,
  anchor: ResolvedAnchor | null,
  deps: ResolveLocationDeps,
): ResolvedLocation => ({
  surface,
  anchor,
  unreadBoundary: unreadBoundaryOf(
    intent,
    deps.readChannelStatus(intent.hint.channelId),
    newestSnapshotCreatedAt(deps.snapshotRows),
  ),
});

const parseConversation = (
  value: unknown,
): {
  channelId: string;
  conversationId: string;
  createdAt: number;
  record: Record<string, unknown>;
} | null => {
  const record = asRecord(value);
  const channelId = str(record?.['channelId']);
  const conversationId = str(record?.['conversationId']);
  const createdAt = positive(record?.['createdAt']);
  if (!record || !channelId || !conversationId || createdAt === null) {
    return null;
  }
  return { channelId, conversationId, createdAt, record };
};

const parseMessage = (
  value: unknown,
): {
  messageId: string;
  createdAt: number;
  isDeleted: boolean;
  conversation: Record<string, unknown> | null;
} | null => {
  const record = asRecord(value);
  const messageId = str(record?.['messageId']);
  if (!record || !messageId) {
    return null;
  }
  return {
    messageId,
    createdAt: positive(record['createdAt']) ?? 0,
    isDeleted: record['isDeleted'] === true,
    conversation: asRecord(record['conversation']),
  };
};

const surfaceFromConversation = (
  intent: OpenIntent,
  conversation: Record<string, unknown>,
  conversationId: string,
  deps: ResolveLocationDeps,
): Result<OpenSurface, OpenFailure> => {
  const channelId = str(conversation['channelId']) ?? intent.hint.channelId;
  if (channelId !== intent.hint.channelId) {
    return err({ reason: 'not-found' });
  }
  const initialMessageId = str(conversation['initialMessageId']);
  const hintedMessageId = intent.hint.messageId;
  const isMain =
    !intent.hint.threadId &&
    (!hintedMessageId || hintedMessageId === initialMessageId) &&
    !parentMessageIdOf(conversation);
  if (isMain) {
    return ok({ kind: 'channel', channelId });
  }
  const ticketId =
    ticketIdOf(conversation) ?? deps.readCachedTicketId({ channelId, threadId: conversationId });
  return ok(threadSurface(channelId, conversationId, ticketId));
};

const TAIL_FALLBACK_MS = 1_500;

/** After a stale socket the message arrives over REST: later than this, the list stays put. */
export const LATE_REANCHOR_MS = 6_000;

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && error.message === 'timeout';

const withTimeout = async <T>(promise: Promise<T>, remainMs: number): Promise<T> => {
  if (remainMs <= 0) {
    throw new Error('timeout');
  }
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error('timeout')), remainMs);
    }),
  ]);
};

const locationOfMessage = (
  intent: OpenIntent,
  messageId: string,
  queried: unknown,
  snapshotAt: number,
  deps: ResolveLocationDeps,
): Result<ResolvedLocation, OpenFailure> => {
  const parsed = parseMessage(queried);
  if (!parsed || parsed.isDeleted) {
    return err({ reason: 'not-found' });
  }
  const conversation = parsed.conversation;
  const parsedConversation = conversation ? parseConversation(conversation) : null;
  const conversationId =
    parsedConversation?.conversationId ??
    intent.hint.conversationId ??
    intent.hint.threadId ??
    messageId;
  const createdAt = parsed.createdAt > 0 ? parsed.createdAt : snapshotAt;
  if (createdAt <= 0) {
    return err({ reason: 'not-found' });
  }
  const surface = conversation
    ? surfaceFromConversation(intent, conversation, conversationId, deps)
    : ok(intent.surface);
  if (!surface.ok) {
    return surface;
  }
  const anchor: ResolvedAnchor = { conversationId, messageId, createdAt };
  return ok(locationOf(intent, surface.value, anchor, deps));
};

const resolveJumpByMessage = async (
  intent: OpenIntent,
  messageId: string,
  deps: ResolveLocationDeps,
  remainMs: number,
): Promise<Result<ResolvedLocation, OpenFailure>> => {
  const snapshotAt = snapshotCreatedAt(deps.snapshotRows, messageId);
  const threadId = intent.surface.kind === 'channel' ? null : intent.surface.threadId;
  if (snapshotAt > 0 && threadId && intent.hint.threadId === threadId) {
    // A reply already known in this thread lands without the server.
    const anchor = { conversationId: threadId, messageId, createdAt: snapshotAt };
    const local = resolveLocal(intent, deps);
    return local.ok ? ok({ ...local.value, anchor }) : local;
  }
  if (snapshotAt > 0 && intent.surface.kind === 'channel' && !intent.hint.threadId) {
    return ok(
      locationOf(
        intent,
        intent.surface,
        {
          conversationId: intent.hint.conversationId ?? messageId,
          messageId,
          createdAt: snapshotAt,
        },
        deps,
      ),
    );
  }
  // A notification for a channel message that cannot be found in time (offline) lands at the
  // newest, as in v2. The message may still arrive (REST after a stale socket): it is handed to
  // `onLateMessage` within `LATE_REANCHOR_MS`, and the caller moves the list only if the user
  // has not taken it over.
  const fallsBackToTail =
    intent.entry === 'notification' && intent.surface.kind === 'channel' && !intent.hint.threadId;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const lookup = deps.runMessage(messageId);
  let queried: unknown;
  try {
    queried = await withTimeout(
      lookup,
      fallsBackToTail ? Math.min(remainMs, deps.tailFallbackMs ?? TAIL_FALLBACK_MS) : remainMs,
    );
  } catch (error) {
    if (fallsBackToTail && isTimeout(error)) {
      void lookup.then(
        late => {
          const location = locationOfMessage(intent, messageId, late, snapshotAt, deps);
          if (location.ok && location.value.surface.kind === 'channel') {
            if (now() - startedAt <= LATE_REANCHOR_MS) deps.onLateMessage?.(location.value);
          }
        },
        () => undefined,
      );
      return ok(locationOf(intent, intent.surface, null, deps));
    }
    throw error;
  }
  return locationOfMessage(intent, messageId, queried, snapshotAt, deps);
};

const resolveJumpByConversation = async (
  intent: OpenIntent,
  conversationId: string,
  deps: ResolveLocationDeps,
  remainMs: number,
): Promise<Result<ResolvedLocation, OpenFailure>> => {
  const queried = await withTimeout(deps.runConversation(conversationId), remainMs);
  const parsed = parseConversation(queried);
  if (!parsed) {
    return err({ reason: 'not-found' });
  }
  const surface = surfaceFromConversation(intent, parsed.record, parsed.conversationId, deps);
  if (!surface.ok) {
    return surface;
  }
  const messageId = str(parsed.record['initialMessageId']) ?? parsed.conversationId;
  const anchor: ResolvedAnchor = {
    conversationId: parsed.conversationId,
    messageId,
    createdAt: parsed.createdAt,
  };
  return ok(locationOf(intent, surface.value, anchor, deps));
};

const resolveLocal = (
  intent: OpenIntent,
  deps: ResolveLocationDeps,
): Result<ResolvedLocation, OpenFailure> => {
  const { channelId, threadId } = intent.hint;
  const ticketId =
    intent.surface.kind === 'ticket-thread'
      ? intent.surface.ticketId
      : threadId
        ? (ticketIdOf(deps.readStoredConversation?.(channelId, threadId) ?? null) ??
          deps.readCachedTicketId({ channelId, threadId }))
        : null;
  const surface: OpenSurface =
    ticketId && threadId ? threadSurface(channelId, threadId, ticketId) : intent.surface;
  return ok(locationOf(intent, surface, null, deps));
};

/**
 * One resolver. How we arrived does not pick the landing; the payload does.
 *
 *   named message                         → fetch it (push, link, search, show-in-channel)
 *   jump entry + conversation, no message → fetch that conversation
 *   else                                  → tail (unread divider is row chrome, not a landing)
 *
 * `hint.createdAt` is never the anchor cursor (it is often the parent).
 */
export const resolveLocation = async (
  intent: OpenIntent,
  deps: ResolveLocationDeps,
): Promise<Result<ResolvedLocation, OpenFailure>> => {
  const now = deps.now ?? Date.now;
  const budgetMs = deps.budgetMs ?? 4_000;
  const started = now();
  const remain = (): number => budgetMs - (now() - started);
  try {
    const messageId = intent.hint.messageId;
    if (messageId) {
      return await resolveJumpByMessage(intent, messageId, deps, remain());
    }
    const conversationId = intent.hint.conversationId ?? intent.hint.threadId;
    if (isJumpEntry(intent.entry) && conversationId && !intent.hint.threadId) {
      return await resolveJumpByConversation(intent, conversationId, deps, remain());
    }
    if (isJumpEntry(intent.entry) && intent.hint.threadId) {
      return await resolveJumpByConversation(intent, intent.hint.threadId, deps, remain());
    }
    return resolveLocal(intent, deps);
  } catch (error) {
    if (isTimeout(error)) {
      return err({ reason: 'timeout', stage: 'resolving' });
    }
    return err({ reason: 'not-found' });
  }
};
