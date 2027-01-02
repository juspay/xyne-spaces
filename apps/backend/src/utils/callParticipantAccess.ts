import { InvitationResponse, type CallParticipantMetadata } from '@xyne/shared';

/**
 * Whether a participant row gives its user access to what the call left behind (transcript,
 * recordings, notes). Not when the host removed them, nor when they asked to join and are
 * still waiting or were turned down. Someone invited who declined keeps it.
 *
 * Removal is read from `metadata.removedByHost`, not `response`: the LiveKit participant_left
 * webhook overwrites the response with LEFT. Being let back in clears the flag.
 */
export function participantHasCallAccess(participant: {
  userId: string;
  invitedBy: string;
  response: string | null;
  metadata: unknown;
}): boolean {
  if ((participant.metadata as CallParticipantMetadata | null)?.removedByHost === true) return false;
  if (participant.response === InvitationResponse.REQUESTED || participant.response === InvitationResponse.REJECTED) return false;
  // Requests turned down before REJECTED existed were saved as DECLINED; a request is its own inviter.
  return !(participant.response === InvitationResponse.DECLINED && participant.invitedBy === participant.userId);
}
