// Who a LiveKit participant is, from its kind and identity. Kept free of other imports so it is
// cheap to load (liveKitService re-exports it).
import type { ParticipantInfo } from 'livekit-server-sdk';
import { ParticipantInfo_Kind } from '@livekit/protocol';

export function isAgentParticipant(participant: ParticipantInfo): boolean {
  return participant.kind === ParticipantInfo_Kind.AGENT || participant.identity.startsWith('agent-');
}

// Voice agents (e.g. the Ming call sandbox) join as `agent-voice-*`: agents like any other (no
// user row, never a human), but not the call's transcription agent, so they never count towards
// its dispatch status, presence checks or redispatch.
export function isVoiceAgentIdentity(identity: string): boolean {
  return identity.startsWith('agent-voice-');
}

export function isTranscriptionAgentParticipant(participant: ParticipantInfo): boolean {
  return isAgentParticipant(participant) && !isVoiceAgentIdentity(participant.identity);
}

export function isHumanParticipant(participant: ParticipantInfo): boolean {
  return !isAgentParticipant(participant) && participant.kind !== ParticipantInfo_Kind.EGRESS;
}
