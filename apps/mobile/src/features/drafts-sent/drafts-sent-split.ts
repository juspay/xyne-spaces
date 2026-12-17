import { addDays, differenceInCalendarDays, format, startOfDay } from 'date-fns';

import {
  dayMonthYearOf,
  formatShortRelative,
} from '@/src/features/conversation/model/message-time';

import type { DelayedMessageRow, DraftMessageRow, SentMessageRow } from './drafts-sent-utils';
import type { TwinReplyDraftView } from './twin-draft-utils';

/** The new Drafts & Sent screen's tabs. Twin's suggestions sit at the top of Drafts. */
export type DraftsSentView = 'drafts' | 'scheduled' | 'sent';

/** The `tab` param, as the classic screen and the composer's scheduled banner pass it; its "twin" is Drafts now. */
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
