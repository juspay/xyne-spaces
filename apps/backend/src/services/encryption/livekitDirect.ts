/**
 * LiveKit work done here with a plain API key pair, for an install with no egress gateway and no
 * encryption (local, the test stack, the public build). Only sendLivekit calls it, and never when
 * encryption is on. The operations, permissions and limits are the gateway's, so what works here is
 * not refused there.
 */
import { AccessToken, TokenVerifier, TrackSource, type VideoGrant } from 'livekit-server-sdk';
import { config } from '@/config/env';
import type { LivekitOperation } from '@/services/encryption/types';

/** The gateway's limits, in seconds. */
const MAX_JOIN_TTL = 60 * 60;
const AGENT_TTL = 5 * 60;
const API_TTL = 60;

const SOURCES = new Map<string, TrackSource>([
  ['camera', TrackSource.CAMERA],
  ['microphone', TrackSource.MICROPHONE],
  ['screen_share', TrackSource.SCREEN_SHARE],
  ['screen_share_audio', TrackSource.SCREEN_SHARE_AUDIO],
]);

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

export interface LivekitDirectAnswer {
  status: number;
  body: unknown;
}

/** Does the operation; `body` is an `api` call's JSON. */
export async function livekitDirect(operation: LivekitOperation, body: string, signal: AbortSignal): Promise<LivekitDirectAnswer> {
  switch (operation.type) {
    case 'api':
      return callApi(operation.service, operation.method, body, signal);
    case 'join-token':
      return { status: 200, body: { token: await joinToken(operation) } };
    case 'agent-token':
      return { status: 200, body: { token: await sign({ agent: true }, AGENT_TTL) } };
    case 'verify-webhook':
      return { status: 200, body: { valid: await isSignedWebhook(operation.token, operation.bodySha256) } };
  }
}

function sign(grant: VideoGrant, ttl: number, participant: { identity?: string; name?: string; metadata?: string } = {}): Promise<string> {
  const token = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, { ...participant, ttl });
  token.addGrant(grant);
  return token.toJwt();
}

async function joinToken(operation: Extract<LivekitOperation, { type: 'join-token' }>): Promise<string> {
  const { room, identity, name, metadata, ttlSecs, canPublishSources } = operation;
  if (!room || !identity) throw new Error('A join token needs a room and an identity');
  if (!Number.isInteger(ttlSecs) || ttlSecs < 1 || ttlSecs > MAX_JOIN_TTL) throw new Error('ttlSecs is out of range');
  const sources = canPublishSources?.map((name) => {
    const source = SOURCES.get(name);
    if (source === undefined) throw new Error('canPublishSources has an unknown source');
    return source;
  });
  const grant: VideoGrant = {
    roomJoin: true,
    room,
    canPublish: sources === undefined || sources.length > 0,
    canSubscribe: true,
    canPublishData: true,
    ...(sources && { canPublishSources: sources }),
  };
  return sign(grant, ttlSecs, { identity, name, metadata });
}

/** Whether LiveKit signed this token over a body with this hash. */
async function isSignedWebhook(token: string, bodySha256: string): Promise<boolean> {
  try {
    const claims = await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(token);
    return bodySha256 !== '' && claims.sha256 === bodySha256;
  } catch {
    return false;
  }
}

/** The permission LiveKit asks for this method: the methods the backend uses and no other. */
function apiGrant(service: string, method: string, body: string): VideoGrant {
  const name = `${service}/${method}`;
  if (name === 'RoomService/CreateRoom' || name === 'RoomService/DeleteRoom') return { roomCreate: true };
  if (name === 'RoomService/ListRooms') return { roomList: true };
  if (!ROOM_METHODS.has(name)) throw new Error(`Not a LiveKit method the backend calls: ${name}`);
  const { room } = JSON.parse(body) as { room?: unknown };
  if (typeof room !== 'string' || !room) throw new Error('The LiveKit request names no room');
  return { roomAdmin: true, room };
}

async function callApi(service: string, method: string, body: string, signal: AbortSignal): Promise<LivekitDirectAnswer> {
  const token = await sign(apiGrant(service, method, body), API_TTL);
  // ws:// and wss:// are LiveKit's signalling URLs; its API is at the same host over http(s).
  const origin = config.livekit.url.replace(/^ws/, 'http').replace(/\/+$/, '');
  const response = await fetch(`${origin}/twirp/livekit.${service}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body,
    redirect: 'manual',
    signal,
  });
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    // Not LiveKit's JSON (a proxy's error page): its status is what counts.
    return { status: response.status, body: text };
  }
}
