import { InvitationResponse, type CallParticipantMetadata } from '@xyne/shared';

type Participant = { callId: string; response: string | null; metadata?: unknown } | null | undefined;

/** A lobby decision (admit or decline) is the host's alone, about a request still waiting in that call. */
export function assertLobbyDecision(
  call: { id: string; createdByUserId: string } | null | undefined,
  participant: Participant,
  userId: string,
): void {
  if (!call) throw new Error('Call not found');
  if (call.createdByUserId !== userId) throw new Error('Only the host can admit or decline people');
  if (!participant || participant.callId !== call.id || participant.response !== InvitationResponse.REQUESTED) {
    throw new Error('Join request not found');
  }
}

/** Someone the host removed comes back only once the host admits them (their row is then ACCEPTED). */
export function assertNotRemovedByHost(participant: Participant): void {
  const metadata = participant?.metadata as CallParticipantMetadata | null | undefined;
  if (metadata?.removedByHost && participant?.response !== InvitationResponse.ACCEPTED) {
    throw new Error('The host removed you from this call: ask to join again');
  }
}
