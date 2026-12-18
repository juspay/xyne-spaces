import type { CallDisplayData } from '@/src/types/calls';

/** The filter over earlier calls. Live and upcoming calls show whatever it is set to. */
export type CallsFilter = 'all' | 'missed' | 'recorded';

export const CALLS_FILTERS: ReadonlyArray<{ value: CallsFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'missed', label: 'Missed' },
  { value: 'recorded', label: 'Recorded' },
];

/**
 * One row of the Calls list, top to bottom: the action buttons, live calls,
 * the next scheduled call, then earlier calls by day.
 *
 * An earlier row knows whether it opens or closes its day, so a light theme
 * can round the card the day's rows sit on.
 */
export type CallsListItem =
  | { type: 'actions'; key: string }
  | { type: 'label'; key: string; label: string }
  | { type: 'live'; key: string; call: CallDisplayData }
  | { type: 'next'; key: string; calls: readonly CallDisplayData[] }
  | { type: 'earlier-header'; key: string }
  | { type: 'day'; key: string; label: string }
  | { type: 'row'; key: string; call: CallDisplayData; first: boolean; last: boolean }
  | { type: 'empty'; key: string; filter: CallsFilter };

const DAY_MS = 86_400_000;

function startOfDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** When a call happened: its start, or for one that never started, when it was due or made. */
export function callTimestamp(call: CallDisplayData): number {
  return call.startedAt ?? call.startsAt ?? call.createdAt;
}

/** "Today", "Yesterday", then "Mon, 14 Dec", with the year only when it isn't this one. */
export function dayLabel(ts: number, now: number): string {
  const day = startOfDay(ts);
  const today = startOfDay(now);
  if (day === today) return 'Today';
  if (day === today - DAY_MS) return 'Yesterday';
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(
    undefined,
    sameYear
      ? { weekday: 'short', day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' },
  );
}

/**
 * Happening now: a live call, or a scheduled one whose start has passed and
 * whose end hasn't. The second kind is the one the classic list offers Join on.
 */
export function isLiveNow(call: CallDisplayData, now: number): boolean {
  if (call.isActive) return true;
  if (!call.isScheduled || call.startsAt === null) return false;
  return call.startsAt <= now && (call.endsAt === null || call.endsAt > now);
}

function matchesFilter(call: CallDisplayData, filter: CallsFilter): boolean {
  if (filter === 'missed') return call.isMissed;
  if (filter === 'recorded') return call.hasRecording;
  return true;
}

type BuildCallsListInput = {
  /** History, newest first, with live calls among it: `useCalls().calls` on its All tab. */
  calls: readonly CallDisplayData[];
  /** Scheduled calls still to start, soonest first. */
  upcoming: readonly CallDisplayData[];
  filter: CallsFilter;
  now: number;
};

/**
 * The Calls list. Empty input gives the actions and one empty row; a filter
 * that matches nothing keeps the earlier header, so the filter can be changed
 * back.
 */
export function buildCallsList({
  calls,
  upcoming,
  filter,
  now,
}: BuildCallsListInput): CallsListItem[] {
  const items: CallsListItem[] = [{ type: 'actions', key: 'actions' }];

  const live = calls.filter(call => isLiveNow(call, now));
  const earlier = calls.filter(call => !isLiveNow(call, now));

  if (live.length === 0 && upcoming.length === 0 && earlier.length === 0) {
    items.push({ type: 'empty', key: 'empty:none', filter: 'all' });
    return items;
  }

  if (live.length > 0) {
    items.push({ type: 'label', key: 'label:live', label: 'Live now' });
    for (const call of live) {
      items.push({ type: 'live', key: `live:${call.id}`, call });
    }
  }

  if (upcoming.length > 0) {
    items.push({ type: 'label', key: 'label:next', label: 'Next' });
    items.push({ type: 'next', key: 'next', calls: upcoming });
  }

  if (earlier.length === 0) return items;

  items.push({ type: 'earlier-header', key: 'earlier' });

  const shown = earlier.filter(call => matchesFilter(call, filter));
  if (shown.length === 0) {
    items.push({ type: 'empty', key: `empty:${filter}`, filter });
    return items;
  }

  let day: number | null = null;
  shown.forEach((call, index) => {
    const ts = callTimestamp(call);
    const callDay = startOfDay(ts);
    const first = callDay !== day;
    if (first) {
      items.push({ type: 'day', key: `day:${callDay}`, label: dayLabel(ts, now) });
      day = callDay;
    }
    const next = shown[index + 1];
    const last = next === undefined || startOfDay(callTimestamp(next)) !== callDay;
    items.push({ type: 'row', key: call.id, call, first, last });
  });

  return items;
}

/**
 * The next call's badge: a countdown inside the hour, its start time later
 * today, its date after that. Three lines, read top to bottom.
 */
export function nextCallBadge(
  startsAt: number,
  now: number,
): { top: string; main: string; bottom: string } {
  const minutes = Math.max(0, Math.ceil((startsAt - now) / 60_000));
  if (minutes < 60) return { top: 'IN', main: String(minutes), bottom: 'MIN' };

  const d = new Date(startsAt);
  if (startOfDay(startsAt) === startOfDay(now)) {
    const hours = d.getHours();
    const h12 = hours % 12 === 0 ? 12 : hours % 12;
    return {
      top: 'AT',
      main: `${h12}:${String(d.getMinutes()).padStart(2, '0')}`,
      bottom: hours < 12 ? 'AM' : 'PM',
    };
  }
  return {
    top: d.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase(),
    main: String(d.getDate()),
    bottom: d.toLocaleDateString(undefined, { month: 'short' }).toUpperCase(),
  };
}

/** "10:30 – 11:00", in the phone's clock style. */
export function timeRange(startsAt: number, endsAt: number | null): string {
  const fmt = (ts: number): string =>
    new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return endsAt === null ? fmt(startsAt) : `${fmt(startsAt)} – ${fmt(endsAt)}`;
}

/**
 * An earlier call's second line: when, then how it went. The direction icon
 * beside it says who called.
 */
export function rowDetail(call: CallDisplayData): string {
  const time = new Date(callTimestamp(call)).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  let status: string | null = call.durationMs > 0 ? durationLabel(call.durationMs) : null;
  if (call.isMissed) status = 'Missed';
  else if (call.didNotAnswer) status = 'No answer';
  else if (call.isScheduled) status = 'Didn’t start';
  return status ? `${time} · ${status}` : time;
}

/** How long a call lasted: "40 s", "27 min", "1 h 5 min". */
export function durationLabel(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** How long a live call has been going: "Just started", "12 min", "1 h 5 min". */
export function elapsedLabel(startedAt: number | null, now: number): string {
  if (startedAt === null) return 'Starting';
  const minutes = Math.floor((now - startedAt) / 60_000);
  if (minutes < 1) return 'Just started';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
