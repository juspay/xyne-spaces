// Ownership end to end: who Ming hears, and how control of it moves (../src/livekit/control.js).
// Three fake people (Asha, Ben, and Cara the host) join a temporary room on the local LiveKit with
// the running bot, play tones into their mics, and send the dashboard's voice-agent messages.
// Run it from the bot's image, which has the dependencies (test.sh does this):
//   docker run --rm --network host --entrypoint node ming-call-sandbox /agent/test/ownership.mjs
// Prints PASS/FAIL lines; exits 1 if any check fails.
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { AudioFrame, AudioSource, LocalAudioTrack, Room, RoomEvent, TrackPublishOptions, TrackSource } from '@livekit/rtc-node';

const LIVEKIT_URL = process.env.LIVEKIT_URL || 'ws://localhost:7880';
const KEY = process.env.LIVEKIT_API_KEY || 'localdevkey', SECRET = process.env.LIVEKIT_API_SECRET || 'localdevsecret';
const CONTROL = process.env.CONTROL || 'http://localhost:7700';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (path, method = 'POST') => fetch(CONTROL + path, { method }).then((r) => r.json());

const status = await api('/status', 'GET');
const AGENT = status.identity;
if (status.inCall) { console.log('FAIL the bot is already in a call; end it first'); process.exit(1); }

const svc = new RoomServiceClient(LIVEKIT_URL.replace(/^ws/, 'http'), KEY, SECRET);
const name = 'ming-ownership-test-' + Date.now();
await svc.createRoom({ name, emptyTimeout: 120, metadata: JSON.stringify({ createdBy: 'cara' }) });

async function person(id, displayName) {
  const token = new AccessToken(KEY, SECRET, { identity: id, name: displayName });
  token.addGrant({ roomJoin: true, room: name, canPublish: true, canSubscribe: true, canPublishData: true });
  const room = new Room();
  await room.connect(LIVEKIT_URL, await token.toJwt(), { autoSubscribe: false });
  const source = new AudioSource(24000, 1);
  await room.localParticipant.publishTrack(LocalAudioTrack.createAudioTrack('mic', source), new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
  const p = { room, state: null };
  room.on(RoomEvent.DataReceived, (payload, from, _kind, topic) => {
    if (topic === 'voice-agent' && from?.identity === AGENT) p.state = JSON.parse(new TextDecoder().decode(payload));
  });
  p.send = (m) => room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ ...m, agent: AGENT })),
    { reliable: true, topic: 'voice-agent', destination_identities: [AGENT] });
  p.speak = async (ms) => {   // a 300 Hz tone, then a second of silence, in real time
    const n = 480;
    for (let t = 0; t < ms / 20 + 50; t++) {
      const s = new Int16Array(n);
      if (t < ms / 20) for (let i = 0; i < n; i++) s[i] = Math.round(8000 * Math.sin((2 * Math.PI * 300 * (t * n + i)) / 24000));
      await source.captureFrame(new AudioFrame(s, 24000, 1, n));
    }
  };
  return p;
}

const owner = (p) => p.state?.owner?.id ?? null;
const pending = (p) => p.state?.pending?.id ?? null;
const turns = async () => (await api('/status', 'GET')).turnsHeard;
async function hears(p) {   // does Ming take a turn when p speaks?
  const before = await turns();
  await p.speak(1200);
  await sleep(1000);
  return (await turns()) > before;
}
let failed = 0;
const check = (label, ok) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); };

try {
  const asha = await person('asha', 'Asha'), ben = await person('ben', 'Ben');
  await api(`/join?url=/call/${name}`);
  await sleep(3000);
  check('everyone gets the state on join; nobody owns Ming', asha.state?.type === 'state' && owner(asha) === null && ben.state?.type === 'state');
  check('with no owner, Ming hears nobody', !(await hears(asha)));

  await asha.send({ type: 'claim' }); await sleep(1500);
  check('Asha takes Ming when it is free', owner(asha) === 'asha' && owner(ben) === 'asha');
  check('Ming hears Asha', await hears(asha));
  check("Ming doesn't hear Ben", !(await hears(ben)));

  await ben.send({ type: 'approve', to: 'ben' }); await sleep(1000);
  check("Ben can't pass Ming to himself (he isn't the owner)", owner(asha) === 'asha');
  await ben.send({ type: 'claim' }); await sleep(1000);
  check("Ben's request waits for Asha", owner(asha) === 'asha' && pending(asha) === 'ben');
  await asha.send({ type: 'deny' }); await sleep(1000);
  check('Asha can deny it', owner(asha) === 'asha' && pending(asha) === null);
  await ben.send({ type: 'claim' }); await sleep(1000);
  await asha.send({ type: 'approve', to: 'ben' }); await sleep(2000);
  check('Asha can pass Ming to Ben', owner(asha) === 'ben' && pending(asha) === null);
  check('then Ming hears Ben', await hears(ben));
  check("and doesn't hear Asha", !(await hears(asha)));

  const cara = await person('cara', 'Cara'); await sleep(2500);
  check('a late joiner gets the state', owner(cara) === 'ben');
  await cara.send({ type: 'claim' }); await sleep(1500);
  check('the host takes over without asking', owner(asha) === 'cara');
  await cara.room.disconnect(); await sleep(2500);
  check('the owner leaving frees Ming', owner(asha) === null && (await api('/status', 'GET')).owner === null);

  await asha.room.disconnect(); await ben.room.disconnect();
} catch (e) {
  failed++;
  console.log(`FAIL ${e.message}`);
} finally {
  await api('/leave').catch(() => {});
  await svc.deleteRoom(name).catch(() => {});
}
process.exit(failed ? 1 : 0);
