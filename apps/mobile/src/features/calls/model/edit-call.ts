import { CallRingNotification } from '@xyne/shared';

import { startOfDay } from './schedule';

const MINUTE = 60_000;

/** A scheduled call as the edit form needs it. */
export type EditableCall = {
  title: string | null;
  startsAt: number | null;
  endsAt: number | null;
  createdByUserId: string;
  callUpdatesChannel?: string | null | undefined;
};

type ParticipantRow = {
  userId: string;
  isExternal: boolean;
  email?: string | null | undefined;
  ringNotification?: string | null | undefined;
};

/** What the edit form opens on. */
export type EditPrefill = {
  title: string;
  day: Date;
  startMinutes: number;
  duration: number;
  /** Teammates, without me. Empty for a channel call: the channel invites them. */
  personIds: string[];
  guests: string[];
  ring: boolean;
  postUpdates: boolean;
  updatesChannelId: string | null;
};

/**
 * Reads a scheduled call into the form, as the web app's edit does: a call
 * in a channel I can see invites the channel; any other call invites its
 * teammates, me aside. Guests are the participants from outside, by email.
 * It rings unless the organizer's own row turned ringing off.
 */
export function editPrefill(
  call: EditableCall,
  participants: readonly ParticipantRow[],
  me: string,
  inVisibleChannel: boolean,
): EditPrefill {
  const start = new Date(call.startsAt ?? Date.now());
  const duration =
    call.startsAt && call.endsAt && call.endsAt > call.startsAt
      ? Math.round((call.endsAt - call.startsAt) / MINUTE)
      : 30;
  const internal = participants.filter(row => !row.isExternal);
  const organizerRow = internal.find(row => row.userId === call.createdByUserId) ?? internal[0];

  return {
    title: call.title ?? '',
    day: startOfDay(start),
    startMinutes: start.getHours() * 60 + start.getMinutes(),
    duration,
    personIds: inVisibleChannel
      ? []
      : internal.map(row => row.userId).filter(userId => userId !== me),
    guests: participants
      .filter(row => row.isExternal && row.email)
      .map(row => (row.email as string).toLowerCase())
      .sort(),
    ring: organizerRow?.ringNotification !== CallRingNotification.DISABLED,
    postUpdates: Boolean(call.callUpdatesChannel),
    updatesChannelId: call.callUpdatesChannel ?? null,
  };
}
