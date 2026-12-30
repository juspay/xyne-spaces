import { BookmarkEntityType, ChannelScopeType, type Bookmark as BookmarkRow } from '@xyne/shared';
import { addDays, differenceInCalendarDays, format, startOfDay } from 'date-fns';

import {
  clockLabel,
  dayMonthYearOf,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from '@/src/features/conversation/model/message-time';
import { buildReminderMessagePreview } from '@/src/features/chat/v3/model/reminder';
import {
  scheduleDateLabel,
  scheduleWhenLabel,
} from '@/src/features/conversation/model/schedule-time';

const PREVIEW_MAX_LENGTH = 180;

export type BookmarkTab = 'all' | 'reminder' | 'complete';

export type BookmarkReminderRecord = {
  channelId?: string;
  channelName?: string;
  channelScopeType?: string;
  conversationId?: string;
  enabled?: boolean;
  initialMessageId?: string;
  messagePreview?: string;
  remindAt?: string;
  senderName?: string;
  status?: string;
  threadId?: string;
};

export type HydratedBookmarkMessage = {
  messageId: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt: number;
  hasAttachment: boolean;
  isDeleted: boolean;
  conversation?: {
    channelId?: string;
    conversationId?: string;
    initialMessageId?: string;
    createdAt?: number;
  } | null;
  attachments?: readonly unknown[] | null;
};

export const BOOKMARK_TABS: readonly { id: BookmarkTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'reminder', label: 'Reminder' },
  { id: 'complete', label: 'Complete' },
];

const metadataRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readString = (record: Record<string, unknown> | null, key: string): string | undefined => {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
};

const REMINDER_STRING_FIELDS = [
  'channelId',
  'channelName',
  'channelScopeType',
  'conversationId',
  'initialMessageId',
  'messagePreview',
  'remindAt',
  'senderName',
  'status',
  'threadId',
] as const;

export const readReminderRecord = (metadata: unknown): BookmarkReminderRecord | null => {
  const reminder = metadataRecord(metadataRecord(metadata)?.['reminder']);
  if (!reminder) return null;

  const context = metadataRecord(reminder['context']);
  const out: BookmarkReminderRecord = {};

  for (const field of REMINDER_STRING_FIELDS) {
    const value = readString(reminder, field) ?? readString(context, field);
    if (!value) continue;

    switch (field) {
      case 'channelId':
        out.channelId = value;
        break;
      case 'channelName':
        out.channelName = value;
        break;
      case 'channelScopeType':
        out.channelScopeType = value;
        break;
      case 'conversationId':
        out.conversationId = value;
        break;
      case 'initialMessageId':
        out.initialMessageId = value;
        break;
      case 'messagePreview':
        out.messagePreview = value;
        break;
      case 'remindAt':
        out.remindAt = value;
        break;
      case 'senderName':
        out.senderName = value;
        break;
      case 'status':
        out.status = value;
        break;
      case 'threadId':
        out.threadId = value;
        break;
    }
  }

  if (typeof reminder['enabled'] === 'boolean') {
    out.enabled = reminder['enabled'];
  }

  return out;
};

export const isBookmarkMarkedDone = (metadata: unknown): boolean => {
  const completion = metadataRecord(metadataRecord(metadata)?.['completion']);
  const completedAt = completion?.['completedAt'];
  return (
    completion?.['done'] === true && typeof completedAt === 'string' && completedAt.trim() !== ''
  );
};

export const getCompletionTimestamp = (bookmark: BookmarkRow): number => {
  const completion = metadataRecord(metadataRecord(bookmark.metadata)?.['completion']);
  const completedAt = completion?.['completedAt'];
  if (typeof completedAt === 'string') {
    const parsed = Date.parse(completedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return bookmark.updatedAt;
};

export const isMessageBookmark = (bookmark: BookmarkRow): boolean =>
  bookmark.entityType === BookmarkEntityType.MESSAGE && !bookmark.isDeleted;

export const isCompletedBookmark = (bookmark: BookmarkRow): boolean =>
  bookmark.isCompleted || isBookmarkMarkedDone(bookmark.metadata);

export const isCompletedMessageBookmark = (bookmark: BookmarkRow): boolean =>
  isMessageBookmark(bookmark) && isCompletedBookmark(bookmark);

export const isActiveMessageBookmark = (bookmark: BookmarkRow): boolean =>
  isMessageBookmark(bookmark) && !isCompletedBookmark(bookmark);

export const isActiveBookmark = (bookmark: BookmarkRow): boolean =>
  !bookmark.isDeleted && !isCompletedBookmark(bookmark);

const bookmarkEntityKey = (bookmark: BookmarkRow): string =>
  `${bookmark.entityType}:${bookmark.entityId}`;

export const getReminderTimestamp = (bookmark: BookmarkRow): number | null => {
  const reminder = readReminderRecord(bookmark.metadata);
  if (!reminder?.remindAt) return null;
  const parsed = Date.parse(reminder.remindAt);
  return Number.isFinite(parsed) ? parsed : null;
};

export const hasActiveReminder = (bookmark: BookmarkRow): boolean => {
  const reminder = readReminderRecord(bookmark.metadata);
  if (!reminder) return false;
  if (reminder.enabled === false) return false;
  if (reminder.status === 'SENT' || reminder.status === 'CANCELLED') return false;
  return getReminderTimestamp(bookmark) !== null;
};

export const compareActiveBookmarks = (a: BookmarkRow, b: BookmarkRow): number => {
  const now = Date.now();
  const reminderA = getReminderTimestamp(a);
  const reminderB = getReminderTimestamp(b);
  const rankA = reminderA === null ? 2 : reminderA <= now ? 0 : 1;
  const rankB = reminderB === null ? 2 : reminderB <= now ? 0 : 1;

  if (rankA !== rankB) return rankA - rankB;
  if (rankA !== 2 && reminderA !== null && reminderB !== null) {
    return reminderA - reminderB;
  }
  return b.createdAt - a.createdAt;
};

export const compareCompletedBookmarks = (a: BookmarkRow, b: BookmarkRow): number =>
  b.updatedAt - a.updatedAt;

export const partitionMessageBookmarks = (
  bookmarks: readonly BookmarkRow[],
): {
  all: BookmarkRow[];
  reminder: BookmarkRow[];
  complete: BookmarkRow[];
} => {
  const messageBookmarks = bookmarks.filter(isMessageBookmark);
  const all = messageBookmarks.filter(isActiveMessageBookmark).sort(compareActiveBookmarks);
  const reminder = all.filter(hasActiveReminder);
  const activeKeys = new Set(all.map(bookmarkEntityKey));
  const seenIds = new Set<string>();
  const complete = messageBookmarks
    .filter(isCompletedMessageBookmark)
    .filter(bookmark => {
      if (seenIds.has(bookmark.id)) return false;
      seenIds.add(bookmark.id);
      return !activeKeys.has(bookmarkEntityKey(bookmark));
    })
    .sort(compareCompletedBookmarks);

  return { all, reminder, complete };
};

/** The new Bookmarks screen's tabs. Every message bookmark is in exactly one. */
export type BookmarkView = 'saved' | 'reminders' | 'completed';

/** The heading a run of cards sits under. */
export type BookmarkGroup = 'overdue' | 'today' | 'tomorrow' | 'later' | 'thisWeek' | 'earlier';

export type BookmarkSection = { group: BookmarkGroup; bookmarks: BookmarkRow[] };

export type BookmarkSplit = Record<BookmarkView, BookmarkSection[]>;

/** "This week" is today and the six days before it. */
const WEEK_DAYS = 7;

/**
 * A reminder the Reminders tab can place: it has a time, and was neither
 * turned off, cancelled nor dismissed (which the server treats as finished).
 * Unlike `hasActiveReminder`, a SENT one counts: it fired, but nobody has
 * marked it done, which is what overdue means.
 */
const hasPlaceableReminder = (bookmark: BookmarkRow): boolean => {
  const reminder = readReminderRecord(bookmark.metadata);
  if (!reminder || reminder.enabled === false) return false;
  if (reminder.status === 'CANCELLED' || reminder.status === 'DISMISSED') return false;
  return getReminderTimestamp(bookmark) !== null;
};

/** Sorted rows into their groups, in `order`, leaving out the empty ones. */
const sectionsOf = (
  rows: readonly BookmarkRow[],
  groupOf: (row: BookmarkRow) => BookmarkGroup,
  order: readonly BookmarkGroup[],
): BookmarkSection[] =>
  order
    .map(group => ({ group, bookmarks: rows.filter(row => groupOf(row) === group) }))
    .filter(section => section.bookmarks.length > 0);

/**
 * The Bookmarks screen's three tabs, grouped. Saved is the active bookmarks
 * without a placeable reminder, most recently saved or changed first (one
 * brought back from Completed, or whose reminder was cleared, counts as new);
 * Reminders the ones with one, soonest first, anything due by `now` overdue;
 * Completed the classic `complete` list, most recently done first.
 */
export const splitBookmarks = (bookmarks: readonly BookmarkRow[], now: number): BookmarkSplit => {
  const { all, complete } = partitionMessageBookmarks(bookmarks);
  const midnight = startOfDay(now);
  const today = midnight.getTime();
  const tomorrow = addDays(midnight, 1).getTime();
  const dayAfterTomorrow = addDays(midnight, 2).getTime();
  const weekStart = addDays(midnight, 1 - WEEK_DAYS).getTime();
  const remindAt = (row: BookmarkRow): number => getReminderTimestamp(row) ?? now;
  const savedAt = (row: BookmarkRow): number => Math.max(row.updatedAt, row.createdAt);

  const saved = all
    .filter(row => !hasPlaceableReminder(row))
    .sort((a, b) => savedAt(b) - savedAt(a));
  const reminders = all.filter(hasPlaceableReminder).sort((a, b) => remindAt(a) - remindAt(b));
  const completed = [...complete].sort(
    (a, b) => getCompletionTimestamp(b) - getCompletionTimestamp(a),
  );

  return {
    saved: sectionsOf(
      saved,
      row => (savedAt(row) >= today ? 'today' : savedAt(row) >= weekStart ? 'thisWeek' : 'earlier'),
      ['today', 'thisWeek', 'earlier'],
    ),
    reminders: sectionsOf(
      reminders,
      row => {
        const at = remindAt(row);
        if (at <= now) return 'overdue';
        if (at < tomorrow) return 'today';
        return at < dayAfterTomorrow ? 'tomorrow' : 'later';
      },
      ['overdue', 'today', 'tomorrow', 'later'],
    ),
    completed: sectionsOf(
      completed,
      row => (getCompletionTimestamp(row) >= weekStart ? 'thisWeek' : 'earlier'),
      ['thisWeek', 'earlier'],
    ),
  };
};

export const countBookmarks = (sections: readonly BookmarkSection[]): number =>
  sections.reduce((total, section) => total + section.bookmarks.length, 0);

/** "9:00 am" today or tomorrow, where its section already names the day; "Mon 21 Dec, 10:00 am" otherwise. */
export const reminderTimeLabel = (remindAt: number, now: number): string => {
  const days = differenceInCalendarDays(remindAt, now);
  return days === 0 || days === 1
    ? clockLabel(new Date(remindAt))
    : scheduleWhenLabel(new Date(remindAt));
};

/**
 * Beside Change reminder, where no section names the day: "9:00 am" today,
 * "Tomorrow, 9:00 am", then "Mon 21 Dec".
 */
export const reminderMenuLabel = (remindAt: number, now: number): string => {
  const days = differenceInCalendarDays(remindAt, now);
  if (days === 0) return clockLabel(new Date(remindAt));
  if (days === 1) return `Tomorrow, ${clockLabel(new Date(remindAt))}`;
  return scheduleDateLabel(new Date(remindAt));
};

/** After a reminder is set, its time always: "9:00 am", "Tomorrow, 9:00 am", then "Mon 21 Dec, 9:00 am". */
export const reminderSetLabel = (remindAt: number, now: number): string => {
  const days = differenceInCalendarDays(remindAt, now);
  return days === 0 || days === 1
    ? reminderMenuLabel(remindAt, now)
    : scheduleWhenLabel(new Date(remindAt));
};

/** "1h 10m", "45m", "3d". */
const spanLabel = (ms: number): string => {
  const minutes = Math.floor(ms / MS_PER_MINUTE);
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  if (ms >= MS_PER_DAY) return `${Math.floor(ms / MS_PER_DAY)}d`;
  const rest = minutes % 60;
  return rest > 0 ? `${Math.floor(minutes / 60)}h ${rest}m` : `${Math.floor(minutes / 60)}h`;
};

/**
 * Beside a reminder's time: "3h 50m ago" once it is due, "in 1h 10m" while it
 * is later today, and nothing further out, where the time says enough.
 */
export const reminderRelativeLabel = (remindAt: number, now: number): string => {
  if (remindAt <= now)
    return now - remindAt < MS_PER_MINUTE ? 'now' : `${spanLabel(now - remindAt)} ago`;
  return differenceInCalendarDays(remindAt, now) === 0 ? `in ${spanLabel(remindAt - now)}` : '';
};

/** "Done today", "Done yesterday", "Done Tue" within the week, then "Done 9 Dec". */
export const completedLabel = (completedAt: number, now: number): string => {
  const daysAgo = differenceInCalendarDays(now, completedAt);
  if (daysAgo <= 0) return 'Done today';
  if (daysAgo === 1) return 'Done yesterday';
  if (daysAgo < WEEK_DAYS) return `Done ${format(completedAt, 'EEE')}`;
  return `Done ${dayMonthYearOf(new Date(completedAt), new Date(now))}`;
};

/** A message's own time: "11:02 am" today, "14 Dec" before. */
export const bookmarkMessageTimeLabel = (sentAt: number, now: number): string =>
  differenceInCalendarDays(sentAt, now) === 0
    ? clockLabel(new Date(sentAt))
    : dayMonthYearOf(new Date(sentAt), new Date(now));

/** A copy of a bookmark's metadata without `keys`: the reminder, the completion. */
export const omitBookmarkMetadata = (
  metadata: unknown,
  keys: readonly string[],
): Record<string, unknown> => {
  const next = { ...metadataRecord(metadata) };
  for (const key of keys) delete next[key];
  return next;
};

export const truncateBookmarkPreview = (value: string): string =>
  value.length > PREVIEW_MAX_LENGTH ? `${value.slice(0, PREVIEW_MAX_LENGTH - 1)}...` : value;

/** The text a bookmark shows. A reminder's copy outlives its message, so it only covers loading. */
export const bookmarkPreview = (
  message: HydratedBookmarkMessage | null | undefined,
  isLoaded: boolean,
  reminderCopy: string | undefined,
): string => {
  if (message?.isDeleted) return 'Message deleted';
  if (!message && isLoaded) return 'Message unavailable';
  return truncateBookmarkPreview(
    (!message && reminderCopy) ||
      buildReminderMessagePreview(
        message?.content,
        !!message?.hasAttachment || !!message?.attachments?.length,
      ),
  );
};

export const formatBookmarkDateLabel = (timestamp: number): string =>
  new Date(timestamp).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

export const formatReminderFallbackLabel = (reminder: BookmarkReminderRecord): string => {
  if (reminder.status === 'SENT') return 'Reminder sent';
  if (reminder.status === 'CANCELLED') return 'Reminder cancelled';
  if (reminder.remindAt) {
    const parsed = Date.parse(reminder.remindAt);
    if (Number.isFinite(parsed)) {
      return `Reminder for ${new Date(parsed).toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })}`;
    }
  }
  return 'Reminder set';
};

export const normalizeScopeType = (value: string | undefined): ChannelScopeType | undefined => {
  if (
    value === ChannelScopeType.DEFAULT ||
    value === ChannelScopeType.DM ||
    value === ChannelScopeType.GROUP_DM ||
    value === ChannelScopeType.TICKET ||
    value === ChannelScopeType.DOCUMENT
  ) {
    return value;
  }
  return undefined;
};

export const getBookmarkSurface = (scopeType: string | undefined): 'channels' | 'dms' =>
  scopeType === ChannelScopeType.DM || scopeType === ChannelScopeType.GROUP_DM ? 'dms' : 'channels';

export type BookmarkChatOpenTarget = {
  channelId: string;
  messageId: string;
  conversationId?: string;
  threadId?: string;
  createdAt?: number;
  surface: 'channels' | 'dms';
  scopeType?: ChannelScopeType;
};

/**
 * Builds the chat-open payload for a bookmark row. Channel opens must include
 * `createdAt` so the list can load the linked historical window instead of the
 * latest page (which cannot reach very old messages within expansion budget).
 */
export const resolveBookmarkChatOpenTarget = ({
  bookmarkEntityId,
  channelId,
  conversationId,
  scopeType,
  reminder,
  hydratedMessage,
}: {
  bookmarkEntityId: string;
  channelId: string;
  conversationId?: string | null | undefined;
  scopeType?: string | undefined;
  reminder?: BookmarkReminderRecord | null | undefined;
  hydratedMessage?: HydratedBookmarkMessage | null | undefined;
}): BookmarkChatOpenTarget | null => {
  const trimmedChannelId = channelId.trim();
  if (!trimmedChannelId) return null;

  const resolvedConversationId =
    (typeof conversationId === 'string' && conversationId.trim()
      ? conversationId.trim()
      : undefined) ??
    (typeof reminder?.conversationId === 'string' && reminder.conversationId.trim()
      ? reminder.conversationId.trim()
      : undefined) ??
    (typeof hydratedMessage?.conversation?.conversationId === 'string' &&
    hydratedMessage.conversation.conversationId.trim()
      ? hydratedMessage.conversation.conversationId.trim()
      : undefined) ??
    (typeof hydratedMessage?.conversationId === 'string' && hydratedMessage.conversationId.trim()
      ? hydratedMessage.conversationId.trim()
      : undefined);

  const initialMessageId =
    reminder?.initialMessageId ?? hydratedMessage?.conversation?.initialMessageId;
  const threadId =
    reminder?.threadId ??
    (initialMessageId && initialMessageId !== bookmarkEntityId && resolvedConversationId
      ? resolvedConversationId
      : undefined);

  const conversationCreatedAt =
    typeof hydratedMessage?.conversation?.createdAt === 'number' &&
    Number.isFinite(hydratedMessage.conversation.createdAt)
      ? hydratedMessage.conversation.createdAt
      : typeof hydratedMessage?.createdAt === 'number' && Number.isFinite(hydratedMessage.createdAt)
        ? hydratedMessage.createdAt
        : undefined;

  const normalizedScope = normalizeScopeType(scopeType);

  return {
    channelId: trimmedChannelId,
    messageId: bookmarkEntityId,
    ...(resolvedConversationId ? { conversationId: resolvedConversationId } : {}),
    ...(threadId ? { threadId } : {}),
    ...(conversationCreatedAt !== undefined ? { createdAt: conversationCreatedAt } : {}),
    surface: getBookmarkSurface(normalizedScope),
    ...(normalizedScope ? { scopeType: normalizedScope } : {}),
  };
};
