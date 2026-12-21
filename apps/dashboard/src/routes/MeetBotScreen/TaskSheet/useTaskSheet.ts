import { useCallback, useState, type ComponentType } from 'react';
import { AlarmDefault, CalendarEvent, CalendarTimer, type PikaIconProps } from '@xyne/icons';

export interface Call {
  /** The call's external id, as in /meet-bot/calls/:callId/detail. */
  id: string;
  title: string;
  daysAgo: number;
  people: string[];
}

export interface Action {
  id: string;
  text: string;
  /** Days from today; negative is overdue, null is undated. */
  due: number | null;
  callId: string;
  quote: string;
  speaker: string;
}

export interface Decision {
  id: string;
  text: string;
  callId: string;
  why: string;
}

// ponytail: empty until the backend extracts actions and decisions from calls; swap these
// three for queries then.
export const CALLS: Call[] = [];
export const ACTIONS: Action[] = [];
export const DECISIONS: Decision[] = [];

/** Open actions are grouped by how soon they're due, most urgent first. */
export const DUE_GROUPS: {
  label: string;
  icon: ComponentType<PikaIconProps>;
  match: (action: Action) => boolean;
}[] = [
  {
    label: 'Overdue and today',
    icon: AlarmDefault,
    match: action => action.due !== null && action.due <= 0,
  },
  {
    label: 'Upcoming',
    icon: CalendarTimer,
    match: action => action.due !== null && action.due > 0,
  },
  { label: 'No date', icon: CalendarEvent, match: action => action.due === null },
];

export const callOf = (id: string): Call => CALLS.find(call => call.id === id) ?? CALLS[0]!;

export const whenLabel = (daysAgo: number): string =>
  daysAgo === 0 ? 'Today' : daysAgo === 1 ? 'Yesterday' : `${daysAgo} days ago`;

export function dueInfo(due: number | null): { label: string; urgent: boolean } {
  if (due === null) return { label: 'No date', urgent: false };
  if (due < 0) return { label: due === -1 ? 'Yesterday' : `${-due} days late`, urgent: true };
  if (due === 0) return { label: 'Today', urgent: true };
  if (due === 1) return { label: 'Tomorrow', urgent: false };
  return {
    // A weekday only names one day within the coming week; past that, the date.
    label: dueDate(due).toLocaleDateString(
      undefined,
      due < 7 ? { weekday: 'long' } : { month: 'short', day: 'numeric' },
    ),
    urgent: false,
  };
}

/** An action's due offset (days from today) as a date. */
export function dueDate(due: number): Date {
  const date = new Date();
  date.setDate(date.getDate() + due);
  return date;
}

/**
 * Which calls' tasks are shown. `include` lists the only calls to show; `exclude` lists calls to
 * hide, so calls recorded later still show up. No calls means everything, in either mode.
 */
export interface CallFilter {
  mode: 'include' | 'exclude';
  calls: string[];
}

export const NO_FILTER: CallFilter = { mode: 'include', calls: [] };

export const passes = (filter: CallFilter, callId: string): boolean =>
  filter.calls.length === 0 || filter.calls.includes(callId) === (filter.mode === 'include');

export interface TaskSheetState {
  filter: CallFilter;
  setFilter: (filter: CallFilter) => void;
  /** The one call in view when the filter narrows to a single call, else null. */
  scope: string | null;
  /** Open actions in scope, in due order. */
  pending: Action[];
  completed: Action[];
  decisions: Decision[];
  /** The action in the detail pane: the one picked, else the most urgent open one. */
  selected: Action | undefined;
  select: (id: string) => void;
  isDone: (id: string) => boolean;
  toggleDone: (id: string) => void;
  /** The key of the ticket created from an action, e.g. XYNE-67120. */
  ticketOf: (id: string) => string | undefined;
  linkTicket: (id: string, ticketKey: string) => void;
}

/**
 * The Task sheet's state: scope, selection, what's done and which tickets are linked. Local only
 * for now, so a reload resets it (the tickets themselves are real and stay).
 */
export function useTaskSheet(): TaskSheetState {
  const [done, setDone] = useState(() => new Set<string>());
  const [tickets, setTickets] = useState<Record<string, string>>({});
  const [filter, setFilterState] = useState<CallFilter>(NO_FILTER);
  const [pickedId, select] = useState<string | null>(null);
  const scope = filter.mode === 'include' && filter.calls.length === 1 ? filter.calls[0]! : null;

  const toggleDone = useCallback((id: string): void => {
    setDone(prev => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const linkTicket = useCallback((id: string, ticketKey: string): void => {
    setTickets(prev => ({ ...prev, [id]: ticketKey }));
  }, []);

  const setFilter = useCallback((next: CallFilter): void => {
    setFilterState(next);
    select(null);
  }, []);

  // Soonest due first within each group; undated last.
  const inScope = ACTIONS.filter(action => passes(filter, action.callId)).sort(
    (a, b) => (a.due ?? Infinity) - (b.due ?? Infinity),
  );
  const pending = inScope.filter(action => !done.has(action.id));
  const completed = inScope.filter(action => done.has(action.id));
  // The detail pane is always open: the row picked, else the top row (most urgent, as sorted).
  const selected = inScope.find(action => action.id === pickedId) ?? pending[0] ?? completed[0];

  return {
    filter,
    setFilter,
    scope,
    pending,
    completed,
    decisions: DECISIONS.filter(decision => passes(filter, decision.callId)),
    selected,
    select,
    isDone: id => done.has(id),
    toggleDone,
    ticketOf: id => tickets[id],
    linkTicket,
  };
}
