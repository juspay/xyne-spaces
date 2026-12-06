// Ming call bot: joins a Xyne call as a LiveKit agent participant (no Xyne account), bridges the
// call's audio to Ming, and shares the sandbox's virtual screen. See ../../README.md for the big picture.
import { CFG } from './config.js';
import { closeBrowsers } from './browsers.js';
import { startControlServer } from './control-server.js';
import { joinCall, leaveCall, onJoin, onLeave } from './livekit/call.js';
import { bridge } from './ming/bridge.js';
import { log } from './util.js';
// Registered for their join hooks: Ming's mic track, who owns Ming, and the whiteboard's state.
import './livekit/audio.js';
import './livekit/control.js';
import './livekit/whiteboard.js';

if (!CFG.mingHost) log('[config] MING_HOST is not set: Ming can join calls but cannot hear or speak');

onJoin(() => bridge.start());
onLeave(() => bridge.stop());
startControlServer();

if (CFG.callUrl) {
  await joinCall(CFG.callUrl).catch((e) => log('[call] join failed:', e.message));
} else {
  log('[call] waiting for a call: POST /join?url=<call link>');
}

process.on('SIGTERM', async () => {
  await leaveCall();
  await closeBrowsers();
  process.exit(0);
});
