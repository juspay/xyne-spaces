import { CallStatus } from '@xyne/shared';

import { startOfDay, whenLabel } from './schedule';

const MINUTE = 60_000;

/** "Today, 16:00 – 16:30", from a call's start and end. */
export function callTimeLabel(startsAt: number, endsAt: number | null, now: Date): string {
  const start = new Date(startsAt);
  const duration = endsAt && endsAt > startsAt ? Math.round((endsAt - startsAt) / MINUTE) : 0;
  const label = whenLabel(
    { day: startOfDay(start), startMinutes: start.getHours() * 60 + start.getMinutes(), duration },
    now,
  );
  // Without an end, just the start.
  return duration > 0 ? label : label.replace(/ – .*$/, '');
}

type ManagedCall = { status: string; createdByUserId: string };

/** The organizer of a call that hasn't started may edit or cancel it, as on the web. */
export function canManageCall(call: ManagedCall, userId: string | undefined): boolean {
  return Boolean(userId) && call.status === CallStatus.SCHEDULED && call.createdByUserId === userId;
}

/** A row of the tray's Who card. */
export type TrayInvitee =
  | { kind: 'person'; userId: string; organizer: boolean; inCall: boolean }
  | { kind: 'guest'; email: string };

type ParticipantRow = {
  userId: string;
  isExternal: boolean;
  email?: string | null | undefined;
  joinedAt?: number | null | undefined;
  leftAt?: number | null | undefined;
};

const inCall = (row: ParticipantRow): boolean => Boolean(row.joinedAt) && !row.leftAt;

/**
 * Who a call invites, for the tray: the organizer first, then teammates in
 * the order they were invited, then guests by email. `inCall` marks who is
 * in a live call now.
 */
export function trayInvitees(
  participants: readonly ParticipantRow[],
  organizerId: string,
): TrayInvitee[] {
  const people: TrayInvitee[] = [];
  const guests: TrayInvitee[] = [];
  let organizer: TrayInvitee = {
    kind: 'person',
    userId: organizerId,
    organizer: true,
    inCall: false,
  };
  for (const row of participants) {
    if (row.isExternal) {
      if (row.email) guests.push({ kind: 'guest', email: row.email });
    } else if (row.userId === organizerId) {
      organizer = { ...organizer, inCall: inCall(row) };
    } else {
      people.push({
        kind: 'person',
        userId: row.userId,
        organizer: false,
        inCall: inCall(row),
      });
    }
  }
  return [organizer, ...people, ...guests];
}
