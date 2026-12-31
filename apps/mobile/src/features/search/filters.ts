import type { SearchFilterChip } from '@/src/features/global-search/types';
import {
  DATE_RANGE_OPTIONS,
  DEFAULT_STRUCTURED_FILTERS,
  type ResolvableDateKeyword,
  type StructuredSearchFilters,
} from '@/src/features/global-search/utils/filter-model';

export type FilterPerson = { id: string; label: string };
export type FilterChannel = { id: string; label: string; isPrivate: boolean; isDm?: boolean };
export type FilterGroup = { id: string; label: string };
export type FilterBoard = { id: string; label: string };

/** A ticket's priority, as the backend names it; '' for any. */
export type TicketPriority = '' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const TICKET_PRIORITIES: readonly { value: Exclude<TicketPriority, ''>; label: string }[] = [
  { value: 'LOW', label: 'Low' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'HIGH', label: 'High' },
  { value: 'CRITICAL', label: 'Urgent' },
];

/** How far a ticket has got, as the backend names it. */
export const TICKET_STATUSES = [
  { value: 'TODO', label: 'To do' },
  { value: 'STARTED', label: 'In progress' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'COMPLETED', label: 'Done' },
  { value: 'CANCELLED', label: 'Cancelled' },
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number]['value'];

/**
 * A date filter: one of the backend's keywords, or days of the user's own.
 * Both bounds the same day is "on"; one bound alone is "before" or "after".
 */
export type DateFilter =
  | { kind: 'any' }
  | { kind: 'preset'; keyword: ResolvableDateKeyword }
  | { kind: 'custom'; after: string; before: string };

/**
 * What the server search is narrowed to, beyond the text. Mirrors the
 * dashboard's filters.
 */
export type SearchFilters = {
  /** Said by any of these people. */
  from: readonly FilterPerson[];
  /** In any of these channels; picking one searches it even if you are not in it. */
  in: readonly FilterChannel[];
  /** In a conversation with any of these people. Messages only. */
  with: readonly FilterPerson[];
  /** Mentioning any of these people, channels or groups. Messages only. */
  mentionPeople: readonly FilterPerson[];
  mentionChannels: readonly FilterChannel[];
  mentionGroups: readonly FilterGroup[];
  date: DateFilter;
  /** Only channels you are in. On by default, as on the dashboard. */
  onlyMyChannels: boolean;
  /** The words as typed, in that order. */
  exactMatch: boolean;
  /** Messages from bots and automations too. Messages only. */
  includeBots: boolean;
  /** Tickets assigned to any of these people. Tickets only. */
  assignees: readonly FilterPerson[];
  /** Tickets on any of these boards. Tickets only. */
  boards: readonly FilterBoard[];
  /** Tickets at this priority. Tickets only. */
  priority: TicketPriority;
  /** Tickets at any of these stages. Tickets only. */
  statuses: readonly TicketStatus[];
  /** Archived tickets too. Tickets only. */
  showArchived: boolean;
};

export const NO_FILTERS: SearchFilters = {
  from: [],
  in: [],
  with: [],
  mentionPeople: [],
  mentionChannels: [],
  mentionGroups: [],
  date: { kind: 'any' },
  onlyMyChannels: true,
  exactMatch: false,
  includeBots: false,
  assignees: [],
  boards: [],
  priority: '',
  statuses: [],
  showArchived: false,
};

export type FilterTab = 'messages' | 'files' | 'tickets';

/** What only one tab's search can use; the rest is dropped on the way to the others. */
const MESSAGES_ONLY = ['with', 'mentions', 'includeBots'] as const;
type TicketsOnly = 'assignee' | 'board' | 'priority' | 'status' | 'showArchived';

type TabFilter = (typeof MESSAGES_ONLY)[number] | TicketsOnly;

export function appliesTo(filter: TabFilter, tab: FilterTab): boolean {
  if ((MESSAGES_ONLY as readonly string[]).includes(filter)) return tab === 'messages';
  return tab === 'tickets';
}

/** The filters with what `tab` cannot use set back to their defaults. */
export function forTab(filters: SearchFilters, tab: FilterTab): SearchFilters {
  return {
    ...filters,
    ...(tab === 'messages'
      ? {}
      : {
          with: NO_FILTERS.with,
          mentionPeople: NO_FILTERS.mentionPeople,
          mentionChannels: NO_FILTERS.mentionChannels,
          mentionGroups: NO_FILTERS.mentionGroups,
          includeBots: NO_FILTERS.includeBots,
        }),
    ...(tab === 'tickets'
      ? {}
      : {
          assignees: NO_FILTERS.assignees,
          boards: NO_FILTERS.boards,
          priority: NO_FILTERS.priority,
          statuses: NO_FILTERS.statuses,
          showArchived: NO_FILTERS.showArchived,
        }),
  };
}

/** A channel's name after its "#"; a DM's or group's as it is. */
export function channelLabel({ label, isDm }: FilterChannel): string {
  return isDm ? label : `#${label}`;
}

export function mentionCount(filters: SearchFilters): number {
  return (
    filters.mentionPeople.length + filters.mentionChannels.length + filters.mentionGroups.length
  );
}

/** Everything set away from its default, each counting once per pick. */
export function filterCount(filters: SearchFilters): number {
  return (
    filters.from.length +
    filters.in.length +
    filters.with.length +
    mentionCount(filters) +
    (filters.date.kind === 'any' ? 0 : 1) +
    (filters.onlyMyChannels ? 0 : 1) +
    (filters.exactMatch ? 1 : 0) +
    (filters.includeBots ? 1 : 0) +
    filters.assignees.length +
    filters.boards.length +
    (filters.priority === '' ? 0 : 1) +
    filters.statuses.length +
    (filters.showArchived ? 1 : 0)
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "3 Dec", or "3 Dec 2025" outside this year, from a YYYY-MM-DD day. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  const short = `${day} ${MONTHS[month - 1]}`;
  return year === now.getFullYear() ? short : `${short} ${year}`;
}

export function dateLabel(date: DateFilter): string {
  if (date.kind === 'any') return 'Any time';
  if (date.kind === 'preset') {
    return DATE_RANGE_OPTIONS.find(option => option.value === date.keyword)?.label ?? 'Any time';
  }
  const { after, before } = date;
  if (after && before) {
    return after === before ? `On ${dayLabel(after)}` : `${dayLabel(after)} – ${dayLabel(before)}`;
  }
  return after ? `After ${dayLabel(after)}` : `Before ${dayLabel(before)}`;
}

export function priorityLabel(priority: TicketPriority): string {
  return TICKET_PRIORITIES.find(option => option.value === priority)?.label ?? 'Any';
}

export function statusLabel(status: TicketStatus): string {
  return TICKET_STATUSES.find(option => option.value === status)?.label ?? status;
}

/** One list's choices with `item` added, or taken out if it was there. */
export function toggled<T extends { id: string }>(items: readonly T[], item: T): readonly T[] {
  return items.some(existing => existing.id === item.id)
    ? items.filter(existing => existing.id !== item.id)
    : [...items, item];
}

/** One removable chip per filter that is on, in the dashboard's wording. */
export type FilterChip = { key: string; label: string; remove: () => SearchFilters };

export function chipsFor(filters: SearchFilters): FilterChip[] {
  const without =
    <K extends keyof SearchFilters>(key: K, value: SearchFilters[K]) =>
    (): SearchFilters => ({ ...filters, [key]: value });
  const drop = <T extends { id: string }>(
    key: keyof SearchFilters,
    items: readonly T[],
    id: string,
  ): (() => SearchFilters) => without(key, items.filter(item => item.id !== id) as never);

  return [
    ...filters.from.map(person => ({
      key: `from:${person.id}`,
      label: `From ${person.label}`,
      remove: drop('from', filters.from, person.id),
    })),
    ...filters.in.map(channel => ({
      key: `in:${channel.id}`,
      label: `In ${channelLabel(channel)}`,
      remove: drop('in', filters.in, channel.id),
    })),
    ...filters.with.map(person => ({
      key: `with:${person.id}`,
      label: `With ${person.label}`,
      remove: drop('with', filters.with, person.id),
    })),
    ...filters.mentionPeople.map(person => ({
      key: `mention:${person.id}`,
      label: `Mentions @${person.label}`,
      remove: drop('mentionPeople', filters.mentionPeople, person.id),
    })),
    ...filters.mentionChannels.map(channel => ({
      key: `mention-channel:${channel.id}`,
      label: `Mentions #${channel.label}`,
      remove: drop('mentionChannels', filters.mentionChannels, channel.id),
    })),
    ...filters.mentionGroups.map(group => ({
      key: `mention-group:${group.id}`,
      label: `Mentions @${group.label}`,
      remove: drop('mentionGroups', filters.mentionGroups, group.id),
    })),
    ...(filters.date.kind === 'any'
      ? []
      : [
          { key: 'date', label: dateLabel(filters.date), remove: without('date', NO_FILTERS.date) },
        ]),
    ...(filters.onlyMyChannels
      ? []
      : [{ key: 'all-channels', label: 'All channels', remove: without('onlyMyChannels', true) }]),
    ...(filters.exactMatch
      ? [{ key: 'exact', label: 'Exact match', remove: without('exactMatch', false) }]
      : []),
    ...(filters.includeBots
      ? [{ key: 'bots', label: 'Including bots', remove: without('includeBots', false) }]
      : []),
    ...filters.assignees.map(person => ({
      key: `assignee:${person.id}`,
      label: `Assigned to ${person.label}`,
      remove: drop('assignees', filters.assignees, person.id),
    })),
    ...filters.boards.map(board => ({
      key: `board:${board.id}`,
      label: `Board ${board.label}`,
      remove: drop('boards', filters.boards, board.id),
    })),
    ...(filters.priority === ''
      ? []
      : [
          {
            key: 'priority',
            label: `${priorityLabel(filters.priority)} priority`,
            remove: without('priority', NO_FILTERS.priority),
          },
        ]),
    ...filters.statuses.map(status => ({
      key: `status:${status}`,
      label: statusLabel(status),
      remove: without(
        'statuses',
        filters.statuses.filter(existing => existing !== status),
      ),
    })),
    ...(filters.showArchived
      ? [
          {
            key: 'archived',
            label: 'Including archived',
            remove: without('showArchived', false),
          },
        ]
      : []),
  ];
}

/** The filters as the classic request builder takes them. */
export function toRequestFilters(filters: SearchFilters): {
  chips: SearchFilterChip[];
  structured: StructuredSearchFilters;
  onlyMyChannels: boolean;
  exactMatch: boolean;
  includeBotMessages: boolean;
} {
  const { date } = filters;
  return {
    chips: [
      ...filters.from.map((person): SearchFilterChip => ({
        id: person.id,
        label: person.label,
        prefix: 'from:',
        entityType: 'user',
      })),
      ...filters.in.map((channel): SearchFilterChip => ({
        id: channel.id,
        label: channel.label,
        prefix: 'in:',
        entityType: 'channel',
      })),
    ],
    structured: {
      ...DEFAULT_STRUCTURED_FILTERS,
      withUsers: [...filters.with],
      mentionUsers: [...filters.mentionPeople],
      mentionChannels: filters.mentionChannels.map(({ id, label }) => ({ id, label })),
      mentionGroups: [...filters.mentionGroups],
      dateRange: date.kind === 'preset' ? date.keyword : '',
      after: date.kind === 'custom' ? date.after : '',
      before: date.kind === 'custom' ? date.before : '',
      assignees: [...filters.assignees],
      boards: [...filters.boards],
      priority: filters.priority,
      statuses: [...filters.statuses],
      showArchived: filters.showArchived,
    },
    onlyMyChannels: filters.onlyMyChannels,
    exactMatch: filters.exactMatch,
    includeBotMessages: filters.includeBots,
  };
}
