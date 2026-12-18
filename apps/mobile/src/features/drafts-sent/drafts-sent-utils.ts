import {
  addDays,
  differenceInCalendarDays,
  format,
  formatDistanceToNow,
  isToday,
  isTomorrow,
  isYesterday,
  startOfDay,
} from 'date-fns';
import type { QueryResultType } from '@rocicorp/zero';

import {
  dayMonthYearOf,
  formatShortRelative,
} from '@/src/features/conversation/model/message-time';
import { queries } from '@/src/zero/queries';
import { decodeEntitySet, stripHtmlTags } from '@/src/utils/htmlText';

import type { TwinReplyDraftView } from './twin-draft-utils';

export type DraftsSentTab = 'drafts' | 'scheduled' | 'sent' | 'twin';

export const DRAFTS_SENT_TABS: readonly { id: DraftsSentTab; label: string }[] = [
  { id: 'drafts', label: 'Drafts' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'twin', label: 'Twin drafts' },
  { id: 'sent', label: 'Sent' },
];

export const SENT_PAGE_SIZE = 25;
const PREVIEW_MAX_LENGTH = 180;
const DUE_SOON_MS = 60 * 60 * 1000;

export type DraftMessageRow = QueryResultType<typeof queries.userDrafts>[number] & {
  origin?: string | null;
  metadata?: string | null;
};
export type DelayedMessageRow = QueryResultType<typeof queries.userDelayedMessages>[number];
export type SentMessageRow = QueryResultType<typeof queries.userSentMessagesPaginated>[number];

export type SentListEntry =
  | { type: 'header'; id: string; label: string }
  | { type: 'row'; id: string; message: SentMessageRow };

const DRAFT_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"' };

export const stripDraftHtml = (html: string): string =>
  decodeEntitySet(
    stripHtmlTags(html.replace(/<br\s*\/?>/gi, ' ')),
    DRAFT_ENTITIES,
    Object.keys(DRAFT_ENTITIES),
  )
    .replace(/\s+/g, ' ')
    .trim();

export const truncatePreview = (value: string): string =>
  value.length > PREVIEW_MAX_LENGTH ? `${value.slice(0, PREVIEW_MAX_LENGTH - 1)}...` : value;

export const draftPreviewText = (
  content: string,
  hasAttachment: boolean,
  attachmentFallback = 'Attachment',
  emptyFallback = '(empty draft)',
): string => {
  const plain = stripDraftHtml(content);
  if (plain.length > 0) return truncatePreview(plain);
  if (hasAttachment) return attachmentFallback;
  return emptyFallback;
};

export const hasAttachments = (row: {
  hasAttachment?: boolean | null;
  attachments?: readonly unknown[] | null;
}): boolean => !!(row.hasAttachment || row.attachments?.length);

export const canSendDraft = (content: string, hasAttachment: boolean): boolean =>
  stripDraftHtml(content).length > 0 || hasAttachment;

export const compareDrafts = (a: DraftMessageRow, b: DraftMessageRow): number => {
  const updated = b.updatedAt - a.updatedAt;
  if (updated !== 0) return updated;
  return b.id.localeCompare(a.id);
};

export const isVisibleUserDraft = (row: DraftMessageRow): boolean =>
  row.origin !== 'twin' &&
  ((row.content ?? '').trim() !== '' || (row.attachments?.length ?? 0) > 0);

export const compareScheduled = (a: DelayedMessageRow, b: DelayedMessageRow): number => {
  const scheduled = a.scheduledFor - b.scheduledFor;
  if (scheduled !== 0) return scheduled;
  return a.id.localeCompare(b.id);
};

export const sortDrafts = (rows: readonly DraftMessageRow[]): DraftMessageRow[] =>
  [...rows].filter(isVisibleUserDraft).sort(compareDrafts);

export const sortScheduled = (rows: readonly DelayedMessageRow[]): DelayedMessageRow[] =>
  [...rows].filter(row => row.status === 'PENDING').sort(compareScheduled);

export const formatRelativeTimestamp = (timestamp: number): string =>
  formatDistanceToNow(timestamp, { addSuffix: true });

export const formatSentTime = (timestamp: number): string => format(timestamp, 'h:mm a');

export const isScheduledDueSoon = (scheduledFor: number, now = Date.now()): boolean => {
  const remaining = scheduledFor - now;
  return remaining > 0 && remaining <= DUE_SOON_MS;
};

export const formatScheduledChip = (scheduledFor: number): string => {
  const date = new Date(scheduledFor);
  if (isToday(date)) {
    return `Today, ${format(date, 'h:mm a')}`;
  }
  if (isTomorrow(date)) {
    return `Tomorrow, ${format(date, 'h:mm a')}`;
  }
  return `${format(date, 'MMM d, h:mm a')}`;
};

export const dayKey = (timestamp: number): string => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

export const formatSentDayLabel = (timestamp: number, now = Date.now()): string => {
  const date = new Date(timestamp);
  if (isToday(date)) return 'Today';
  if (isYesterday(date)) return 'Yesterday';
  if (new Date(now).getFullYear() === date.getFullYear()) {
    return format(date, 'EEEE, MMMM d');
  }
  return format(date, 'EEEE, MMMM d, yyyy');
};

export const groupSentByDay = (rows: readonly SentMessageRow[]): SentListEntry[] => {
  const entries: SentListEntry[] = [];
  let lastKey: string | null = null;

  for (const message of rows) {
    const key = dayKey(message.createdAt);
    if (key !== lastKey) {
      entries.push({
        type: 'header',
        id: `day-${key}`,
        label: formatSentDayLabel(message.createdAt),
      });
      lastKey = key;
    }
    entries.push({ type: 'row', id: message.messageId, message });
  }

  return entries;
};

export const composerDraftLookupId = (
  channelId: string,
  conversationId: string | null | undefined,
): string => (conversationId ? `${channelId}:${conversationId}` : channelId);

export const isSentThreadReply = (message: SentMessageRow): boolean => {
  const initialMessageId = message.conversation?.initialMessageId;
  return !!initialMessageId && initialMessageId !== message.messageId;
};

export const parseDraftsSentTab = (value: string | undefined): DraftsSentTab => {
  if (value === 'scheduled' || value === 'sent' || value === 'drafts' || value === 'twin') {
    return value;
  }
  return 'drafts';
};

/** The new screen's tabs; Twin's suggestions sit at the top of Drafts. */
export type DraftsSentView = 'drafts' | 'scheduled' | 'sent';

/** The `tab` param; "twin" opens Drafts. */
export const parseDraftsSentView = (value: string | undefined): DraftsSentView =>
  value === 'scheduled' || value === 'sent' ? value : 'drafts';

/** A card on Drafts: one of Twin's suggested replies, or a draft of the user's own. */
export type DraftItem =
  | { kind: 'twin'; id: string; twin: TwinReplyDraftView }
  | { kind: 'draft'; id: string; draft: DraftMessageRow };

export type DraftsGroup = 'twin' | 'today' | 'thisWeek' | 'earlier';
export type ScheduledGroup = 'pastDue' | 'today' | 'tomorrow' | 'later';

export type Section<G extends string, T> = { group: G; items: T[] };

/** "This week" is today and the six days before it. */
const WEEK_DAYS = 7;

/** Sorted items into their groups, in `order`, leaving out the empty ones. */
const sectionsOf = <G extends string, T>(
  items: readonly T[],
  groupOf: (item: T) => G,
  order: readonly G[],
): Section<G, T>[] =>
  order
    .map(group => ({ group, items: items.filter(item => groupOf(item) === group) }))
    .filter(section => section.items.length > 0);

/**
 * Drafts: Twin's suggestions first, newest first, then the user's own drafts
 * (already sorted, newest edit first) by when they were last edited.
 */
export const groupDrafts = (
  twins: readonly TwinReplyDraftView[],
  drafts: readonly DraftMessageRow[],
  now: number,
): Section<DraftsGroup, DraftItem>[] => {
  const midnight = startOfDay(now);
  const today = midnight.getTime();
  const weekStart = addDays(midnight, 1 - WEEK_DAYS).getTime();
  const items: DraftItem[] = [
    ...twins.map((twin): DraftItem => ({ kind: 'twin', id: twin.id, twin })),
    ...drafts.map((draft): DraftItem => ({ kind: 'draft', id: draft.id, draft })),
  ];
  return sectionsOf(
    items,
    item => {
      if (item.kind === 'twin') return 'twin';
      const at = item.draft.updatedAt;
      if (at >= today) return 'today';
      return at >= weekStart ? 'thisWeek' : 'earlier';
    },
    ['twin', 'today', 'thisWeek', 'earlier'],
  );
};

/**
 * Scheduled (already sorted, soonest first) by the day it sends. One whose
 * time has passed but that has not gone yet is past due, on top: it is the
 * one the user has to act on.
 */
export const groupScheduled = (
  rows: readonly DelayedMessageRow[],
  now: number,
): Section<ScheduledGroup, DelayedMessageRow>[] =>
  sectionsOf(
    rows,
    row => {
      if (row.scheduledFor <= now) return 'pastDue';
      const days = differenceInCalendarDays(row.scheduledFor, now);
      if (days <= 0) return 'today';
      return days === 1 ? 'tomorrow' : 'later';
    },
    ['pastDue', 'today', 'tomorrow', 'later'],
  );

/** Sent (already sorted, newest first) by the day it went: "Today", "Yesterday", "Mon 14 Dec". */
export const groupSent = (
  rows: readonly SentMessageRow[],
  now: number,
): { key: string; label: string; items: SentMessageRow[] }[] => {
  const sections: { key: string; label: string; items: SentMessageRow[] }[] = [];
  for (const row of rows) {
    const key = format(row.createdAt, 'yyyy-MM-dd');
    const last = sections[sections.length - 1];
    if (last?.key === key) {
      last.items.push(row);
      continue;
    }
    sections.push({ key, label: sentDayLabel(row.createdAt, now), items: [row] });
  }
  return sections;
};

/** "Today", "Yesterday", then "Mon 14 Dec", with its year once it is not this year's. */
export const sentDayLabel = (sentAt: number, now: number): string => {
  const days = differenceInCalendarDays(now, sentAt);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return `${format(sentAt, 'EEE')} ${dayMonthYearOf(new Date(sentAt), new Date(now))}`;
};

/** A draft's last edit: "Edited 2h ago" today, "Edited Tue" this week, then "Edited 9 Dec". */
export const editedLabel = (updatedAt: number, now: number): string => {
  const days = differenceInCalendarDays(now, updatedAt);
  if (days <= 0) {
    const ago = formatShortRelative(updatedAt, now);
    return ago === 'now' ? 'Edited just now' : `Edited ${ago}`;
  }
  if (days < WEEK_DAYS) return `Edited ${format(updatedAt, 'EEE')}`;
  return `Edited ${dayMonthYearOf(new Date(updatedAt), new Date(now))}`;
};
