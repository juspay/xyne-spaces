// Who Ming is talking with. One person owns Ming at a time: Ming subscribes to that person's
// microphone only, so LiveKit never sends it anyone else's audio. Ownership moves by request and
// approval, like the dashboard's control of Xyne Automatic.
//
// LiveKit data messages on topic "voice-agent" (dashboard side: apps/dashboard/src/stores/voiceAgentStore.ts).
// Every message names its agent, so voice agents and Xyne Automatic never act on each other's.
//   from people: { type: 'claim' }      take Ming: granted at once if nobody owns it or the sender is
//                                       the host, otherwise it waits for the owner's answer
//                { type: 'release' }    the owner gives Ming up (anyone can then claim it)
//                { type: 'approve', to } the owner passes Ming to whoever is waiting
//                { type: 'deny' }       the owner turns the waiting request down
//                { type: 'sync' }       resend the state (a dashboard that has just started listening)
//   from Ming:   { type: 'state', owner, pending }   each { id, name } or null
// The sender is the identity LiveKit authenticated, never a field of the message.
import { RoomEvent, TrackKind, TrackSource } from '@livekit/rtc-node';
import { CFG } from '../config.js';
import { log } from '../util.js';
import { onJoin, onLeave, room } from './call.js';

const TOPIC = 'voice-agent';

export const control = { owner: null, pending: null };

const ownerListeners = [];
export const onOwnerChange = (fn) => ownerListeners.push(fn);   // fn(owner, previous), each { id, name } or null

const who = (p) => ({ id: p.identity, name: p.name || p.identity });

function hostIdentity(r) {
  try { return JSON.parse(r.metadata || '{}').createdBy ?? null; } catch { return null; }
}

function broadcast() {
  if (!room) return;
  const body = JSON.stringify({ type: 'state', agent: CFG.identity, owner: control.owner, pending: control.pending });
  room.localParticipant.publishData(new TextEncoder().encode(body), { reliable: true, topic: TOPIC })
    .catch((e) => log('[control] send:', e.message));
}

// Subscribes to the owner's microphone and unsubscribes every other audio track.
function subscribeToOwner() {
  if (!room) return;
  for (const p of room.remoteParticipants.values()) {
    for (const publication of p.trackPublications.values()) {
      if (publication.kind !== TrackKind.KIND_AUDIO) continue;
      publication.setSubscribed(p.identity === control.owner?.id && publication.source === TrackSource.SOURCE_MICROPHONE);
    }
  }
}

export function setOwner(owner) {
  const previous = control.owner;
  control.owner = owner;
  control.pending = null;
  subscribeToOwner();
  broadcast();
  if (owner?.id === previous?.id) return;
  log(`[control] ${owner ? `now talking with ${owner.name}` : 'nobody is talking with Ming'}${previous ? ` (was ${previous.name})` : ''}`);
  for (const fn of ownerListeners) fn(owner, previous);
}

function onMessage(m, sender) {
  if (m.agent !== CFG.identity) return;
  const me = who(sender);
  const isOwner = control.owner?.id === me.id;
  switch (m.type) {
    case 'claim':
      if (isOwner) return broadcast();
      if (!control.owner || me.id === hostIdentity(room)) return setOwner(me);
      if (!control.pending) control.pending = me;   // one request waits at a time; a later one is told who is first
      return broadcast();
    case 'release':
      if (isOwner) setOwner(null);
      return;
    case 'approve':
      if (isOwner && control.pending && (!m.to || m.to === control.pending.id)) setOwner(control.pending);
      return;
    case 'deny':
      if (isOwner && control.pending) { control.pending = null; broadcast(); }
      return;
    case 'sync':
      return broadcast();
  }
}

onJoin((r) => {
  control.owner = null;
  control.pending = null;
  r.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (topic !== TOPIC || !participant || participant.identity.startsWith('agent-')) return;
    let m;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
    onMessage(m, participant);
  });
  r.on(RoomEvent.TrackPublished, () => subscribeToOwner());
  r.on(RoomEvent.ParticipantConnected, () => setTimeout(() => room === r && broadcast(), 1000));
  r.on(RoomEvent.ParticipantDisconnected, (p) => {
    if (p.identity === control.owner?.id) setOwner(null);
    else if (p.identity === control.pending?.id) { control.pending = null; broadcast(); }
  });
  subscribeToOwner();
  // Sent after a moment: the others drop data from a participant they haven't seen join yet.
  setTimeout(() => room === r && broadcast(), 1500);
});

onLeave(() => {
  control.owner = null;
  control.pending = null;
});
