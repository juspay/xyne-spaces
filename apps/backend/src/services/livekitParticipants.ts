// Who a LiveKit participant is, from its kind and identity. Kept free of other backend imports so
// it is cheap to load (liveKitService re-exports it).
import type { ParticipantInfo } from 'livekit-server-sdk';
import { ParticipantInfo_Kind } from '@livekit/protocol';
import { isXyneColleagueIdentity, isVoiceAgentIdentity } from '@xyne/shared';

export { isXyneColleagueIdentity, isVoiceAgentIdentity };

export function isAgentParticipant(participant: ParticipantInfo): boolean {
  return participant.kind === ParticipantInfo_Kind.AGENT || participant.identity.startsWith('agent-');
}

export function isTranscriptionAgentParticipant(participant: ParticipantInfo): boolean {
  return isAgentParticipant(participant) && !isVoiceAgentIdentity(participant.identity);
}

export function isHumanParticipant(participant: ParticipantInfo): boolean {
  return !isAgentParticipant(participant) && participant.kind !== ParticipantInfo_Kind.EGRESS;
}
