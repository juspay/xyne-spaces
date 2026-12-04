// Ming call bot: a real Chromium on the sandbox's virtual screen joins a Xyne call as an ordinary
// participant, and its call audio is bridged to Ming. See ../../README.md for the big picture.
import { CFG } from './config.js';
import { closeBrowsers, launchCallBrowser } from './browsers.js';
import { startControlServer } from './control-server.js';
import { bridge } from './ming/bridge.js';
import { log } from './util.js';
import { joinCall } from './xyne/call.js';
import { ensureLoggedIn } from './xyne/session.js';

if (!CFG.mingHost) log('[config] MING_HOST is not set: the bot can join calls but Ming cannot hear or speak');

startControlServer();
await launchCallBrowser();
// A cold browser can be slow to load the dashboard (much slower in a nested Kata microVM), so retry.
for (let attempt = 1; attempt <= 3; attempt++) {
  try { await ensureLoggedIn(); break; } catch (e) { log(`[xyne] sign-in attempt ${attempt} failed:`, e.message); }
}

if (CFG.callUrl) {
  await joinCall(CFG.callUrl).then(() => bridge.start()).catch((e) => log('[xyne] join failed:', e.message));
} else {
  log('[xyne] waiting for a call: POST /join?url=<call link>');
}

process.on('SIGTERM', async () => {
  bridge.stop();
  await closeBrowsers();
  process.exit(0);
});
