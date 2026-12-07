import { ConnectionState, type Room } from 'livekit-client';

export const AGENT_LEFT_CONFIRM_DELAY_MS = 2000;

/**
 * Voice agents (e.g. the Ming call sandbox) join as `agent-voice-*`: the `agent-` prefix keeps
 * the backend treating them as agents, but they are participants people talk to, so their tile
 * always shows, under their own name, and they never count as the transcription agent.
 */
export function isVoiceAgentIdentity(identity: string): boolean {
  return identity.startsWith('agent-voice-');
}

export function isTranscriptionAgentIdentity(identity: string): boolean {
  return identity.startsWith('agent-') && !isVoiceAgentIdentity(identity);
}

/**
 * The agent sits in every call to transcribe, so its tile is just noise until someone
 * actually invokes it via the AI button. Callers pass `showAgent` = agent invoked
 * (and transcription on); otherwise the agent tile is dropped from the tile list.
 */
export function filterAgentTiles<T extends { identity: string }>(
  participants: T[],
  showAgent: boolean,
): T[] {
  return showAgent
    ? participants
    : participants.filter(p => !isTranscriptionAgentIdentity(p.identity));
}

export function shouldConfirmTranscriptionAgentLeft(room: Room): boolean {
  if (room.state !== ConnectionState.Connected) return false;

  return !Array.from(room.remoteParticipants.values()).some(participant =>
    isTranscriptionAgentIdentity(participant.identity),
  );
}

export type TranscriptionDisplayStatus = 'transcribing' | 'connecting' | 'off';

/**
 * The indicator combines the host's on/off intent with whether the agent is actually
 * present. `connecting` covers "meant to be on but the agent isn't here yet" (never joined,
 * or dropped and being redispatched) — it self-heals once the agent (re)joins.
 */
export function deriveTranscriptionDisplayStatus(args: {
  isTranscriptionEnabled: boolean;
  agentPresent: boolean;
}): TranscriptionDisplayStatus {
  if (!args.isTranscriptionEnabled) return 'off';
  return args.agentPresent ? 'transcribing' : 'connecting';
}
