import { CallRingNotification } from '@xyne/shared';

import type {
  CreateRecurringSeriesRequest,
  ScheduleCallRequest,
  UpdateRecurringSeriesRequest,
  UpdateScheduleCallRequest,
} from '@/src/services/Call/callService';

import { GUEST_INVITATION_BODY_HTML } from './guests';
import { recurrenceProblem, recurrenceRule, seriesEndsAt, type Recurrence } from './recurrence';

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;

/** The lengths offered, in minutes. */
export const SCHEDULE_DURATIONS = [15, 30, 45, 60] as const;
export type ScheduleDuration = (typeof SCHEDULE_DURATIONS)[number];

/** Starts the "In N min" picks offer for today. */
export const QUICK_STARTS = [5, 10, 15, 30] as const;

/** The minute wheel's step. */
export const MINUTE_STEP = 5;

/** How many days the day strip offers, today first. */
export const SCHEDULE_DAY_COUNT = 10;

export type ScheduleForm = {
  title: string;
  /** Midnight of the chosen day, local time. */
  day: Date;
  /** Minutes after midnight. Quick picks can land off the wheel's step. */
  startMinutes: number;
  /** Minutes. A new call takes one of `SCHEDULE_DURATIONS`; an edited one keeps its own. */
  duration: number;
  /** People invited, by id. */
  personIds: readonly string[];
  /** The channel invited, if any: everyone in it. */
  channelId: string | null;
  /** Guests outside the workspace, by address. */
  guests: readonly string[];
  ring: boolean;
  email: boolean;
  /** Null for a call that happens once. */
  repeat: Recurrence | null;
  /** Whether the summary and action items go to a channel, and which. */
  postUpdates: boolean;
  updatesChannelId: string | null;
};

/** Midnight of `date`'s day, local time. */
export function startOfDay(date: Date): Date {
  const out = new Date(date);
  out.setHours(0, 0, 0, 0);
  return out;
}

/**
 * The start a new form opens on: the next half hour, as the web app picks it.
 * Before :30 it is :30 this hour; from :30 it is the top of the next.
 */
export function defaultStart(now: Date): { day: Date; startMinutes: number } {
  const start = new Date(now);
  if (now.getMinutes() < 30) start.setMinutes(30, 0, 0);
  else start.setHours(now.getHours() + 1, 0, 0, 0);
  return { day: startOfDay(start), startMinutes: start.getHours() * 60 + start.getMinutes() };
}

/** The day strip: today and the days after it. */
export function scheduleDays(now: Date, count = SCHEDULE_DAY_COUNT): Date[] {
  const today = startOfDay(now);
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(today);
    day.setDate(today.getDate() + i);
    return day;
  });
}

/** The moment `minutes` after `day`'s midnight. Built from the date, so a DST change can't shift it. */
export function atMinutes(day: Date, minutes: number): Date {
  const out = new Date(day);
  out.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return out;
}

/**
 * "In N min" from now, rounded up to the next whole minute, as a day and a
 * start. Past midnight it lands on tomorrow.
 */
export function quickStart(now: Date, inMinutes: number): { day: Date; startMinutes: number } {
  const at = new Date(Math.ceil((now.getTime() + inMinutes * MINUTE) / MINUTE) * MINUTE);
  return { day: startOfDay(at), startMinutes: at.getHours() * 60 + at.getMinutes() };
}

/** The wheels' rows: 00–23, and minutes in steps. */
export const HOUR_ITEMS: readonly string[] = Array.from({ length: 24 }, (_, h) => pad(h));
export const MINUTE_ITEMS: readonly string[] = Array.from({ length: 60 / MINUTE_STEP }, (_, i) =>
  pad(i * MINUTE_STEP),
);

/** Where the wheels sit for a start: an off-step minute shows on the step below it. */
export function wheelIndexes(startMinutes: number): { hour: number; minute: number } {
  return {
    hour: Math.floor(startMinutes / 60),
    minute: Math.floor((startMinutes % 60) / MINUTE_STEP),
  };
}

/** The start the wheels name. */
export function fromWheels(hour: number, minuteIndex: number): number {
  return Math.min(hour * 60 + minuteIndex * MINUTE_STEP, DAY_MINUTES - MINUTE_STEP);
}

/** "14:05". */
export function clockLabel(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** The day strip's top line: TODAY, or the weekday. */
export function dayChipLabel(day: Date, now: Date): string {
  if (day.getTime() === startOfDay(now).getTime()) return 'TODAY';
  return day.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
}

/** "Today, 14:30 – 15:00", "Tomorrow, …" or "Fri 18 Dec, …". */
export function whenLabel(
  form: { day: Date; startMinutes: number; duration: number },
  now: Date,
): string {
  const today = startOfDay(now).getTime();
  const diffDays = Math.round((form.day.getTime() - today) / (DAY_MINUTES * MINUTE));
  const dayPart =
    diffDays === 0
      ? 'Today'
      : diffDays === 1
        ? 'Tomorrow'
        : `${form.day.toLocaleDateString('en-US', { weekday: 'short' })} ${form.day.getDate()} ${form.day.toLocaleDateString('en-US', { month: 'short' })}`;
  const end = atMinutes(form.day, form.startMinutes + form.duration);
  return `${dayPart}, ${clockLabel(form.startMinutes)} – ${clockLabel(end.getHours() * 60 + end.getMinutes())}`;
}

/** What still stops the form from being sent, first problem first; null once it can go. */
export function scheduleProblem(form: ScheduleForm, now: Date): string | null {
  if (form.title.trim().length === 0) return 'Name the call';
  if (atMinutes(form.day, form.startMinutes).getTime() <= now.getTime()) {
    return 'Pick a time later than now';
  }
  if (form.repeat) {
    const problem = recurrenceProblem(form.repeat, form.day);
    if (problem) return problem;
    // A series sends its times as HH:mm, so one can't run past midnight; the web app stops it too.
    if (form.startMinutes + form.duration >= DAY_MINUTES) {
      return 'A repeating call has to end before midnight';
    }
  }
  if (form.personIds.length === 0 && form.channelId === null && form.guests.length === 0) {
    return 'Add people, a channel or a guest';
  }
  // The backend refuses more (callExternalInvitees in @xyne/spec).
  if (form.guests.length > 50) return 'Invite at most 50 guests';
  if (form.postUpdates && !form.updatesChannelId) return 'Pick a channel for call updates';
  return null;
}

/** What the form sends: a call that happens once, or a series. */
export type ScheduleSubmission =
  | { kind: 'once'; request: ScheduleCallRequest }
  | { kind: 'series'; request: CreateRecurringSeriesRequest };

/**
 * The request for a form that `scheduleProblem` passes. `timezone` is the
 * device's, which a series' times and the guests' email are in.
 */
export function scheduleRequest(form: ScheduleForm, timezone: string): ScheduleSubmission {
  const startsAt = atMinutes(form.day, form.startMinutes).getTime();
  const shared = {
    title: form.title.trim(),
    ...(form.channelId ? { channelId: form.channelId } : {}),
    ...(form.personIds.length > 0 ? { targetUserIds: [...form.personIds] } : {}),
    ...(form.ring ? {} : { ringNotification: CallRingNotification.DISABLED }),
    ...(form.email ? { notifyParticipantsByEmail: true } : {}),
    ...(form.postUpdates && form.updatesChannelId
      ? { callUpdatesChannel: form.updatesChannelId }
      : {}),
    ...(form.guests.length > 0
      ? {
          externalInvitees: [...form.guests],
          invitation: { bodyHtml: GUEST_INVITATION_BODY_HTML, timezone },
        }
      : {}),
  };

  if (!form.repeat) {
    return {
      kind: 'once',
      request: {
        ...shared,
        startsAt,
        endsAt: startsAt + form.duration * MINUTE,
        ...(form.guests.length > 0 ? { externalInviteDelivery: 'standalone' as const } : {}),
      },
    };
  }

  const end = form.startMinutes + form.duration;
  return {
    kind: 'series',
    request: {
      ...shared,
      timezone,
      recurrenceRule: recurrenceRule(form.repeat, new Date(startsAt)),
      startTime: clockLabel(form.startMinutes),
      endTime: clockLabel(end),
      startsOn: startsAt,
      ...(form.repeat.ends === 'on' && form.repeat.endsOn
        ? { endsOn: seriesEndsAt(form.repeat.endsOn) }
        : {}),
    },
  };
}

/** Which call an edit saves to: just it, or its whole series. */
export type EditTarget = {
  externalId: string;
  seriesId: string | null;
  applyToSeries: boolean;
};

/**
 * Why an edit can't be saved as asked. Changing the whole series needs a repeat: with
 * "Does not repeat" (or a saved rule the form can't read) there is none, and saving only
 * this call instead would leave the change, a removed guest say, off every other call.
 */
export function editProblem(form: ScheduleForm, target: EditTarget): string | null {
  if (target.applyToSeries && target.seriesId && !form.repeat) {
    return 'Choose how the series repeats, or apply this to only this call';
  }
  return null;
}

/** What saving an edit sends: to one call, or to its series. */
export type EditSubmission =
  | { kind: 'call'; id: string; request: UpdateScheduleCallRequest }
  | { kind: 'series'; id: string; request: UpdateRecurringSeriesRequest };

/**
 * The request saving an edited call, as the web app sends it. Ringing and
 * the guest list always go, so turning either off sticks; people go too
 * when there's no channel, so taking everyone off sticks. Repeat changes go
 * only with the whole series.
 */
export function editRequest(
  form: ScheduleForm,
  timezone: string,
  target: EditTarget,
): EditSubmission {
  const startsAt = atMinutes(form.day, form.startMinutes).getTime();
  const shared = {
    title: form.title.trim(),
    ...(form.postUpdates && form.updatesChannelId
      ? { callUpdatesChannel: form.updatesChannelId }
      : {}),
    ...(form.channelId ? { channelId: form.channelId } : {}),
    ...(form.personIds.length > 0 || !form.channelId ? { targetUserIds: [...form.personIds] } : {}),
    externalInvitees: [...form.guests],
    ...(form.email ? { notifyParticipantsByEmail: true } : {}),
    ringNotification: form.ring ? null : CallRingNotification.DISABLED,
  };

  if (target.applyToSeries && target.seriesId) {
    // `editProblem` stops this first; never fall back to saving only this call.
    if (!form.repeat) throw new Error('A series edit needs a repeat');
    return {
      kind: 'series',
      id: target.seriesId,
      request: {
        ...shared,
        recurrenceRule: recurrenceRule(form.repeat, new Date(startsAt)),
        timezone,
        startTime: clockLabel(form.startMinutes),
        endTime: clockLabel(form.startMinutes + form.duration),
        startsOn: startsAt,
        ...(form.repeat.ends === 'on' && form.repeat.endsOn
          ? { endsOn: seriesEndsAt(form.repeat.endsOn) }
          : {}),
      },
    };
  }
  return {
    kind: 'call',
    id: target.externalId,
    request: { ...shared, startsAt, endsAt: startsAt + form.duration * MINUTE },
  };
}

/** The device's IANA zone, such as "Asia/Kolkata". */
export function deviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
