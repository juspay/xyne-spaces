/**
 * LiveKit tokens: what one may allow and for how long, its signing, and the check of a webhook's. Every
 * LiveKit rule we have is here.
 */
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { utf8ToBytes } from '@noble/hashes/utils';
import type { LivekitKeyPair, LivekitTokenOperation } from '@xyne/spec';

/** The longest a join token may last, in seconds. */
const MAX_JOIN_TTL = 60 * 60;
/** To open the call agent's connection; it asks for a new one each time. */
const AGENT_TTL = 5 * 60;
/** For one API call. */
const API_TTL = 60;
/** Clock difference allowed on a webhook's token, as LiveKit's SDK allows. */
const WEBHOOK_LEEWAY = 10;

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

interface Allowed {
  claims: { sub?: string; name?: string; metadata?: string; video: Record<string, unknown> };
  ttlSecs: number;
  /** An `api` operation's path at our LiveKit. */
  path?: string;
}

/** The token for `operation`, and an `api` one's path; `body` is an `api` call's JSON. Throws when it is not allowed. */
export function livekitToken(operation: LivekitTokenOperation, body: string | undefined, { apiKey, apiSecret, now }: LivekitKeyPair): { token: string; path?: string } {
  const { claims, ttlSecs, path } = allowed(operation, body);
  const input = [{ alg: 'HS256', typ: 'JWT' }, { ...claims, iss: apiKey, nbf: now, exp: now + ttlSecs }].map((part) => base64Url(utf8ToBytes(JSON.stringify(part)))).join('.');
  return { token: `${input}.${signatureOf(input, apiSecret)}`, path };
}

/** The SHA-256 (base64) of the body LiveKit signed this webhook token for; null when it is not LiveKit's or not in time. */
export function livekitWebhook(token: string, { apiKey, apiSecret, now }: LivekitKeyPair): string | null {
  const [header, payload, signature, ...rest] = token.split('.');
  if (!header || !payload || !signature || rest.length > 0 || !same(signature, signatureOf(`${header}.${payload}`, apiSecret))) return null;
  // Signed with our pair, so JSON.
  const { iss, nbf, exp, sha256: hash } = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
  const inTime = (nbf === undefined || (typeof nbf === 'number' && nbf <= now + WEBHOOK_LEEWAY)) && typeof exp === 'number' && exp > now - WEBHOOK_LEEWAY;
  return inTime && iss === apiKey && typeof hash === 'string' && hash ? hash : null;
}

const base64Url = (bytes: Uint8Array) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A JWT's HS256 signature over `<header>.<payload>`. */
const signatureOf = (input: string, secret: string) => base64Url(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(input)));

/** Compares without stopping at the first difference. */
function same(a: string, b: string): boolean {
  let different = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
}

function allowed(operation: LivekitTokenOperation, body = '{}'): Allowed {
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

function joinClaims({ room, identity, name, metadata, ttlSecs, canPublishSources }: Extract<LivekitTokenOperation, { type: 'join-token' }>): Allowed {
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

/** Every voice agent's identity (packages/shared `isVoiceAgentIdentity`). */
const VOICE_AGENT_PREFIX = 'agent-voice-';

/** Other spellings LiveKit reads for a data message's destinations: refused, as only `destinationIdentities` is checked. */
const OTHER_DESTINATIONS = ['destination_identities', 'destinationSids', 'destination_sids'];

/** The permission LiveKit asks for this method: the methods the backend uses and no other. */
function apiGrant(name: string, body: string): Record<string, unknown> {
  if (name === 'RoomService/CreateRoom' || name === 'RoomService/DeleteRoom') return { roomCreate: true };
  if (name === 'RoomService/ListRooms') return { roomList: true };
  const sendData = name === 'RoomService/SendData';
  if (!sendData && !ROOM_METHODS.has(name)) throw new Error('Not a LiveKit method the backend calls');
  let request: Record<string, unknown> | null;
  try {
    request = JSON.parse(body) as Record<string, unknown> | null;
  } catch {
    // Its message could quote the body.
    throw new Error('The LiveKit request is not JSON');
  }
  const room = request?.room;
  if (typeof room !== 'string' || !room) throw new Error('The LiveKit request names no room');
  if (sendData) toVoiceAgentsOnly(request ?? {});
  return { roomAdmin: true, room };
}

/**
 * A data message from the server goes only to the voice agents it names (Xyne Colleague's control,
 * `POST /calls/:callId/colleague-control`), never to people or the whole room: the server holds no
 * call key, so what it sends is not end-to-end encrypted.
 */
function toVoiceAgentsOnly(request: Record<string, unknown>): void {
  const to = request.destinationIdentities;
  const named = Array.isArray(to) && to.length > 0 && to.every((id) => typeof id === 'string' && id.startsWith(VOICE_AGENT_PREFIX) && id.length > VOICE_AGENT_PREFIX.length);
  if (!named || OTHER_DESTINATIONS.some((field) => field in request)) {
    throw new Error('A data message goes only to the voice agents its destinationIdentities name');
  }
}
