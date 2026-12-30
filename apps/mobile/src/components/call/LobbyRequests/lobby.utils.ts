import { InvitationResponse } from '@xyne/shared';

/** A call participant row, as far as the lobby needs it. */
export type LobbyRow = {
  id: string;
  userId: string;
  response: string | null;
  invitedAt: number;
  displayName?: string | null | undefined;
  isExternal?: boolean | undefined;
};

/** Someone waiting to be let in. */
export type LobbyRequest = {
  participantId: string;
  userId: string;
  name: string;
  isGuest: boolean;
};

/**
 * Who is waiting in the lobby: participants asking to join, oldest first so
 * the first to knock is the first asked about. A teammate's row has no name
 * of its own, so theirs comes from the user list; a guest's is the one they
 * typed.
 */
export function lobbyRequests(
  rows: readonly LobbyRow[],
  nameOf: (userId: string) => string | undefined,
): LobbyRequest[] {
  return rows
    .filter(row => row.response === InvitationResponse.REQUESTED)
    .sort((a, b) => a.invitedAt - b.invitedAt)
    .map(row => ({
      participantId: row.id,
      userId: row.userId,
      name: row.displayName?.trim() || nameOf(row.userId) || 'Guest',
      isGuest: Boolean(row.isExternal),
    }));
}

/** Anyone already in the call may let people in, as on the web; the host always may. */
export function canAdmit(rows: readonly LobbyRow[], me: string, isHost: boolean): boolean {
  if (isHost) return true;
  return rows.some(row => row.userId === me && row.response === InvitationResponse.ACCEPTED);
}

const guests = (requests: readonly LobbyRequest[]): number =>
  requests.filter(r => r.isGuest).length;
const guestWord = (count: number): string => `${count} ${count === 1 ? 'guest' : 'guests'}`;

/** ", 1 guest" for the spoken summary of several requests; empty with none. */
export function guestCount(requests: readonly LobbyRequest[]): string {
  const count = guests(requests);
  return count === 0 ? '' : `, ${guestWord(count)}`;
}

/**
 * "Mei Cohen, Aria Khan (guest) and 2 more (1 guest)": guests are marked, as on the single
 * card, those named and those counted.
 */
export function waitingNames(requests: readonly LobbyRequest[]): string {
  const named = requests.slice(0, 2);
  const shown = named.map(r => (r.isGuest ? `${r.name} (guest)` : r.name));
  const rest = requests.slice(named.length);
  if (rest.length === 0) return shown.join(' and ');
  const restGuests = guests(rest);
  const note = restGuests > 0 ? ` (${guestWord(restGuests)})` : '';
  return `${shown.join(', ')} and ${rest.length} more${note}`;
}
