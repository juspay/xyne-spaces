/**
 * What a LiveKit token may allow, and for how long: every LiveKit rule we have is here. This decides
 * and never signs: the encryption service, which alone opens our LiveKit API key pair, signs exactly
 * these claims (adding `iss`, `nbf` and `exp`). With no encryption the backend signs them itself.
 */
import type { LivekitClaimsOperation } from '@xyne/spec';

/** The longest a join token may last, in seconds: the Meet bot's hour is the longest asked for. */
const MAX_JOIN_TTL = 60 * 60;
/** To open the call agent's connection; it asks for a new one each time. */
const AGENT_TTL = 5 * 60;
/** For one API call. */
const API_TTL = 60;

const SOURCES = new Set(['camera', 'microphone', 'screen_share', 'screen_share_audio']);

/** The methods that act on the one room their body names. */
const ROOM_METHODS = new Set([
  'RoomService/ListParticipants',
  'RoomService/RemoveParticipant',
  'RoomService/MutePublishedTrack',
  'RoomService/UpdateParticipant',
  'RoomService/UpdateRoomMetadata',
  'AgentDispatchService/CreateDispatch',
  'AgentDispatchService/DeleteDispatch',
  'AgentDispatchService/ListDispatch',
]);

export interface LivekitClaims {
  claims: { sub?: string; name?: string; metadata?: string; video: Record<string, unknown> };
  ttlSecs: number;
  /** An `api` operation's path at our LiveKit. */
  path?: string;
}

/** The claims for `operation`; `body` is an `api` call's JSON. Throws when it is not allowed. */
export function livekitClaims(operation: LivekitClaimsOperation, body = '{}'): LivekitClaims {
  switch (operation.type) {
    case 'api': {
      const { service, method } = operation;
      return { claims: { video: apiGrant(`${service}/${method}`, body) }, ttlSecs: API_TTL, path: `/twirp/livekit.${service}/${method}` };
    }
    case 'join-token':
      return joinClaims(operation);
    case 'agent-token':
      return { claims: { video: { agent: true } }, ttlSecs: AGENT_TTL };
  }
}

function joinClaims({ room, identity, name, metadata, ttlSecs, canPublishSources }: Extract<LivekitClaimsOperation, { type: 'join-token' }>): LivekitClaims {
  if (!room || !identity) throw new Error('A join token needs a room and an identity');
  if (!Number.isInteger(ttlSecs) || ttlSecs < 1 || ttlSecs > MAX_JOIN_TTL) throw new Error('ttlSecs is out of range');
  if (canPublishSources?.some((source) => !SOURCES.has(source))) throw new Error('canPublishSources has an unknown source');
  return {
    claims: {
      sub: identity,
      ...(name !== undefined && { name }),
      ...(metadata !== undefined && { metadata }),
      video: {
        roomJoin: true,
        room,
        canPublish: canPublishSources === undefined || canPublishSources.length > 0,
        canSubscribe: true,
        canPublishData: true,
        ...(canPublishSources && { canPublishSources }),
      },
    },
    ttlSecs,
  };
}

/** The permission LiveKit asks for this method: the methods the backend uses and no other. */
function apiGrant(name: string, body: string): Record<string, unknown> {
  if (name === 'RoomService/CreateRoom' || name === 'RoomService/DeleteRoom') return { roomCreate: true };
  if (name === 'RoomService/ListRooms') return { roomList: true };
  if (!ROOM_METHODS.has(name)) throw new Error('Not a LiveKit method the backend calls');
  let room: unknown;
  try {
    room = (JSON.parse(body) as { room?: unknown } | null)?.room;
  } catch {
    // Its message could quote the body.
    throw new Error('The LiveKit request is not JSON');
  }
  if (typeof room !== 'string' || !room) throw new Error('The LiveKit request names no room');
  return { roomAdmin: true, room };
}
