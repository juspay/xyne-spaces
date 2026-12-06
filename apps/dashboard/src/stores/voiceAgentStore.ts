/**
 * Voice Agent Store - who each voice agent (agent-voice-*, e.g. Ming) is talking with.
 *
 * One person owns a voice agent at a time and is the only one it hears; ownership moves by
 * request and approval. The agent decides: this store only mirrors the state it broadcasts on the
 * "voice-agent" data topic and sends it requests. Every message names its agent, so voice agents
 * and Xyne Automatic (which has its own ai_control_* messages) never act on each other's.
 * Agent side: tools/ming-call-sandbox/agent/src/livekit/control.js.
 */

import { useSyncExternalStore } from 'react';
import { createStore } from '@xstate/store';
import { RoomEvent, type RemoteParticipant, type Room } from 'livekit-client';
import { isVoiceAgentIdentity } from '../utils/livekitAgent';

const VOICE_AGENT_TOPIC = 'voice-agent';

export interface VoiceAgentPerson {
  id: string;
  name: string;
}

export interface VoiceAgentControl {
  /** The person the agent is talking with, or null when anyone can take it. */
  owner: VoiceAgentPerson | null;
  /** Someone waiting for the owner to pass the agent on. */
  pending: VoiceAgentPerson | null;
}

interface VoiceAgentState {
  agents: Record<string, VoiceAgentControl>;
}

const initialContext: VoiceAgentState = { agents: {} };

export const voiceAgentStore = createStore({
  context: initialContext,
  on: {
    stateReceived: (
      context,
      event: { agent: string; control: VoiceAgentControl },
    ): VoiceAgentState => ({
      agents: { ...context.agents, [event.agent]: event.control },
    }),
    agentLeft: (context, event: { agent: string }): VoiceAgentState => ({
      agents: Object.fromEntries(
        Object.entries(context.agents).filter(([agent]) => agent !== event.agent),
      ),
    }),
    reset: (): VoiceAgentState => initialContext,
  },
});

type VoiceAgentStoreEvent =
  | { type: 'stateReceived'; agent: string; control: VoiceAgentControl }
  | { type: 'agentLeft'; agent: string }
  | { type: 'reset' };

interface TypedVoiceAgentStore {
  subscribe: (cb: () => void) => { unsubscribe: () => void };
  getSnapshot: () => { context: VoiceAgentState };
  send: (event: VoiceAgentStoreEvent) => void;
}

const store = voiceAgentStore as unknown as TypedVoiceAgentStore;

/** The agent's ownership, or undefined until the agent has said. */
export function useVoiceAgentControl(agent: string): VoiceAgentControl | undefined {
  return useSyncExternalStore(
    (cb): (() => void) => {
      const sub = store.subscribe(cb);
      return (): void => {
        sub.unsubscribe();
      };
    },
    (): VoiceAgentControl | undefined => store.getSnapshot().context.agents[agent],
  );
}

export type VoiceAgentCommand =
  | { type: 'claim' }
  | { type: 'release' }
  | { type: 'approve'; to: string }
  | { type: 'deny' }
  | { type: 'sync' };

/** Sends a request to the agent; it answers by broadcasting its new state. */
export function sendVoiceAgentCommand(room: Room, agent: string, command: VoiceAgentCommand): void {
  void room.localParticipant.publishData(
    new TextEncoder().encode(JSON.stringify({ ...command, agent })),
    { reliable: true, topic: VOICE_AGENT_TOPIC, destinationIdentities: [agent] },
  );
}

function toPerson(value: unknown): VoiceAgentPerson | null {
  if (!value || typeof value !== 'object') return null;
  const { id, name } = value as Record<string, unknown>;
  return typeof id === 'string' && typeof name === 'string' ? { id, name } : null;
}

const watchedRooms = new WeakSet<Room>();

/**
 * Starts mirroring this room's voice agents (once per room) and asks each agent already in the
 * call for its state, so a tile that mounts late still shows the right owner.
 */
export function watchVoiceAgents(room: Room): void {
  if (watchedRooms.has(room)) return;
  watchedRooms.add(room);
  store.send({ type: 'reset' });

  room.on(
    RoomEvent.DataReceived,
    (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      // Only the agent itself may say who owns it.
      if (
        topic !== VOICE_AGENT_TOPIC ||
        !participant ||
        !isVoiceAgentIdentity(participant.identity)
      ) {
        return;
      }
      let message: { type?: unknown; agent?: unknown; owner?: unknown; pending?: unknown };
      try {
        message = JSON.parse(new TextDecoder().decode(payload)) as typeof message;
      } catch {
        return;
      }
      if (message.type !== 'state' || message.agent !== participant.identity) return;
      store.send({
        type: 'stateReceived',
        agent: participant.identity,
        control: { owner: toPerson(message.owner), pending: toPerson(message.pending) },
      });
    },
  );
  room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
    if (isVoiceAgentIdentity(participant.identity)) {
      store.send({ type: 'agentLeft', agent: participant.identity });
    }
  });

  for (const participant of room.remoteParticipants.values()) {
    if (isVoiceAgentIdentity(participant.identity)) {
      sendVoiceAgentCommand(room, participant.identity, { type: 'sync' });
    }
  }
}
