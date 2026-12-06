import { ParticipantInfo, ParticipantInfo_Kind } from '@livekit/protocol';
import {
  isAgentParticipant,
  isHumanParticipant,
  isTranscriptionAgentParticipant,
  isVoiceAgentIdentity,
} from './livekitParticipants';

const participant = (identity: string, kind = ParticipantInfo_Kind.STANDARD) =>
  new ParticipantInfo({ identity, kind });

describe('agent participants', () => {
  const transcriber = participant('agent-AJ_abc123', ParticipantInfo_Kind.AGENT);
  const voiceAgent = participant('agent-voice-ming', ParticipantInfo_Kind.AGENT);
  const person = participant('user-1');

  it('treats a voice agent as an agent, never a human', () => {
    expect(isVoiceAgentIdentity(voiceAgent.identity)).toBe(true);
    expect(isAgentParticipant(voiceAgent)).toBe(true);
    expect(isHumanParticipant(voiceAgent)).toBe(false);
  });

  it('does not count a voice agent as the transcription agent', () => {
    expect(isTranscriptionAgentParticipant(voiceAgent)).toBe(false);
    expect(isTranscriptionAgentParticipant(transcriber)).toBe(true);
    expect(isTranscriptionAgentParticipant(participant('agent-legacy'))).toBe(true);
    expect(isTranscriptionAgentParticipant(person)).toBe(false);
  });
});
