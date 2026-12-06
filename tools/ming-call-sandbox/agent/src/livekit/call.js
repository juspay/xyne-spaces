// Ming in the call as a LiveKit participant of kind "agent". The sandbox mints its own token from
// the LiveKit keys, so there is no Xyne account, sign-in or browser on the call side.
import { Room, RoomEvent } from '@livekit/rtc-node';
import { AccessToken } from 'livekit-server-sdk';
import { CFG } from '../config.js';
import { log } from '../util.js';

// Live binding: the connected Room, or null. Other modules import it and always see the current one.
export let room = null;

const joinListeners = [], leaveListeners = [];
export const onJoin = (fn) => joinListeners.push(fn);     // fn(room), right after connecting
export const onLeave = (fn) => leaveListeners.push(fn);   // fn(), after leaving or being disconnected

export const inCall = () => !!room?.isConnected;
const isPerson = (p) => !p.identity.startsWith('agent-');
const LEAVE_WHEN_ALONE_MS = 15000;

// Accepts a full invite link from any host, a /call/<id> path, or a bare id. The id is the call's
// externalId, which is also its LiveKit room name.
export function callIdFrom(link) {
  return String(link).trim().match(/\/call\/([^/?#]+)/)?.[1] || String(link).trim();
}

async function tokenFor(roomName) {
  const token = new AccessToken(CFG.livekitKey, CFG.livekitSecret, { identity: CFG.identity, name: CFG.displayName, ttl: '6h' });
  token.kind = 'agent';
  token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true, canPublishData: true });
  return token.toJwt();
}

// Returns false if already in a call.
export async function joinCall(link) {
  const roomName = callIdFrom(link);
  if (inCall()) { log('[call] already in a call, not joining', roomName); return false; }
  const next = new Room();
  next.on(RoomEvent.Disconnected, (reason) => { if (room === next) { log('[call] disconnected:', reason); left(); } });
  next.on(RoomEvent.ParticipantDisconnected, () => leaveIfAlone(next));
  log('[call] joining', roomName, 'as', CFG.identity);
  // No auto-subscribe: control.js subscribes to the owner's microphone only.
  await next.connect(CFG.livekitUrl, await tokenFor(roomName), { autoSubscribe: false, dynacast: true });
  room = next;
  const others = [...next.remoteParticipants.values()].map((p) => p.identity);
  log('[call] in the call with', others.join(', ') || 'nobody yet');
  for (const fn of joinListeners) await fn(next);
  return true;
}

export async function leaveCall() {
  const current = room;
  if (!current) return;
  left();
  await current.disconnect().catch(() => {});
  log('[call] left the call');
}

function left() {
  room = null;
  for (const fn of leaveListeners) fn();
}

// An agent keeps a LiveKit room alive, so leave once the last person has gone.
function leaveIfAlone(r) {
  setTimeout(() => {
    if (room === r && ![...r.remoteParticipants.values()].some(isPerson)) {
      log('[call] everyone left, leaving too');
      leaveCall();
    }
  }, LEAVE_WHEN_ALONE_MS);
}
