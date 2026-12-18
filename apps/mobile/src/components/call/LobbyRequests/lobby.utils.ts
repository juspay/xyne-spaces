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
