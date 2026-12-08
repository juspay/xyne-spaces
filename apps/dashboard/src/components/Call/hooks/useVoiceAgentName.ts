import { useSelector } from '@xstate/react';
import { roomActor } from '../../../machines/roomMachine';
import { isVoiceAgentIdentity } from '../../../utils/livekitAgent';

/** The name of the voice agent in the call (e.g. Xyne Colleague), or null when there is none. */
export function useVoiceAgentName(): string | null {
  return useSelector(roomActor, state => {
    const agent = state.context.participants.find(p => isVoiceAgentIdentity(p.identity));
    return agent ? agent.name || 'Xyne Colleague' : null;
  });
}

/** What a voice agent misses while transcription is off: it works from the transcript. */
export function voiceAgentMemoryNote(name: string): string {
  return `${name} won't have the call's memory from here on: it only hears what is said to it.`;
}
