import type { DeskAssignmentAgentRow, DeskAssignmentGroup } from '@xyne/shared';

export type TimelineState = 'ONLINE' | 'BREAK' | 'OFFLINE' | 'OTHER';

/** One stretch of an agent's day in a single state. */
export interface TimelineEvent {
  state: TimelineState;
  from: number;
  to: number;
  /** It began before the day, so `from` is the day's start and not when it really began. */
  startedBefore: boolean;
  /** Still running: `to` is now, not an end. */
  ongoing: boolean;
}

export interface AgentDay {
  /** Oldest first. Online is "logged in to the queue"; Offline is "logged out". */
  events: TimelineEvent[];
  /** First time they went Online in the day; null when they never did or were online from its start. */
  firstLoginAt: number | null;
  onlineFromDayStart: boolean;
  /** Last time they went Offline in the day. */
  lastLogoutAt: number | null;
  onlineMs: number;
}

export const TIMELINE_LABEL: Record<TimelineState, string> = {
  ONLINE: 'Online',
  BREAK: 'Break',
  OFFLINE: 'Offline',
  OTHER: 'Paused',
};

/** An agent's day as a run of states: the away periods, with Online filling the gaps. */
export function agentDay(
  agent: DeskAssignmentAgentRow,
  fromMs: number,
  toMs: number,
  endsNow: boolean,
): AgentDay {
  const events: TimelineEvent[] = [];
  let cursor = fromMs;
  const online = (until: number, ongoing: boolean): void => {
    if (until > cursor) {
      events.push({
        state: 'ONLINE',
        from: cursor,
        to: until,
        startedBefore: cursor === fromMs,
        ongoing,
      });
    }
  };
  for (const period of agent.awayPeriods) {
    online(period.from, false);
    events.push({
      state: period.kind,
      from: period.from,
      to: period.to,
      startedBefore: period.startedBeforeRange,
      ongoing: period.ongoing,
    });
    cursor = period.to;
  }
  online(toMs, endsNow);

  const logins = events.filter(event => event.state === 'ONLINE');
  const logouts = events.filter(event => event.state === 'OFFLINE' && !event.startedBefore);
  return {
    events,
    firstLoginAt: logins.find(event => !event.startedBefore)?.from ?? null,
    onlineFromDayStart: logins[0]?.startedBefore === true,
    lastLogoutAt: logouts[logouts.length - 1]?.from ?? null,
    onlineMs: logins.reduce((total, event) => total + event.to - event.from, 0),
  };
}

const pad = (value: number): string => String(value).padStart(2, '0');

const stamp = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const minutes = (ms: number): string => (ms / 60_000).toFixed(1);

const cell = (value: string | number | null): string =>
  value === null ? '' : `"${String(value).replace(/"/g, '""')}"`;

const download = (filename: string, rows: Array<Array<string | number | null>>): string => {
  const csv = rows.map(row => row.map(cell).join(',')).join('\n');
  // The BOM tells Excel the file is UTF-8; without it non-English names show as junk.
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  return filename;
};

interface ExportInput {
  groups: DeskAssignmentGroup[];
  fromMs: number;
  toMs: number;
  endsNow: boolean;
}

const dayOf = (ms: number): string => stamp(ms).slice(0, 10);

/** One row per agent: the day's totals. */
export function downloadAgentDaySummaryCsv({ groups, fromMs, toMs, endsNow }: ExportInput): string {
  const rows: Array<Array<string | number | null>> = [
    [
      'Group',
      'Agent',
      'Date',
      'State now',
      'First login',
      'Last logout',
      'Online (min)',
      'Break (min)',
      'Offline (min)',
      'Paused, type not recorded (min)',
      'Open tickets (this desk)',
      'Open tickets (group)',
      'Assigned',
    ],
  ];
  for (const group of groups) {
    for (const agent of group.agents) {
      const day = agentDay(agent, fromMs, toMs, endsNow);
      rows.push([
        group.name,
        agent.name ?? 'Unknown',
        dayOf(fromMs),
        agent.state === 'INACTIVE' ? 'Switched off' : TIMELINE_LABEL[agent.state],
        day.firstLoginAt !== null
          ? stamp(day.firstLoginAt)
          : day.onlineFromDayStart
            ? 'Online from start of day'
            : null,
        day.lastLogoutAt !== null ? stamp(day.lastLogoutAt) : null,
        minutes(day.onlineMs),
        minutes(agent.breakSeconds * 1000),
        minutes(agent.offlineSeconds * 1000),
        minutes(agent.otherAwaySeconds * 1000),
        agent.openOnDesk,
        agent.openInGroup,
        agent.assignedInRange,
      ]);
    }
  }
  return download(`desk-queue-agents-${dayOf(fromMs)}.csv`, rows);
}

/** One row per state change of each agent, with its start, end and length. */
export function downloadAgentDayEventsCsv({ groups, fromMs, toMs, endsNow }: ExportInput): string {
  const rows: Array<Array<string | number | null>> = [
    ['Group', 'Agent', 'Date', 'State', 'Start', 'End', 'Duration (min)', 'Note'],
  ];
  for (const group of groups) {
    for (const agent of group.agents) {
      for (const event of agentDay(agent, fromMs, toMs, endsNow).events) {
        rows.push([
          group.name,
          agent.name ?? 'Unknown',
          dayOf(fromMs),
          TIMELINE_LABEL[event.state],
          stamp(event.from),
          event.ongoing ? null : stamp(event.to),
          minutes(event.to - event.from),
          [event.startedBefore && 'began before this day', event.ongoing && 'still running']
            .filter(Boolean)
            .join('; '),
        ]);
      }
    }
  }
  return download(`desk-queue-agent-events-${dayOf(fromMs)}.csv`, rows);
}
