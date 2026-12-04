// The two Chromium windows on the sandbox's virtual screen:
//   - the call window: the Xyne dashboard, signed in as the bot, that sits in the call;
//   - the work window: a separate full-screen browser where Ming opens pages and Excalidraw.
//     Screen sharing captures the whole screen, so the work window is what the call sees.
import { chromium } from 'playwright-core';
import { CFG } from './config.js';
import { log } from './util.js';

const CHROMIUM = '/usr/bin/chromium';
const CHROME_ARGS = [
  '--no-sandbox', '--no-first-run', '--no-default-browser-check',
  // getDisplayMedia picks the whole desktop from the real picker list. Don't add
  // --use-fake-ui-for-media-stream: it asks for screen id 0, which the X11 capturer rejects on
  // Xvfb (it wants the XRandR monitor id). Mic and camera are allowed with grantPermissions instead.
  '--auto-select-desktop-capture-source=Entire screen',
  '--enable-usermedia-screen-capturing',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-features=Translate,MediaRouter',
  '--password-store=basic',
];

// Live bindings: other modules import these and always see the current page.
export let callContext, callPage, workBrowser, workPage;

export async function launchCallBrowser() {
  callContext = await chromium.launchPersistentContext('/home/node/profile', {   // profile volume keeps the sign-in
    executablePath: CHROMIUM, headless: false, viewport: null,
    ignoreDefaultArgs: ['--mute-audio', '--enable-automation'],
    args: [...CHROME_ARGS, '--remote-debugging-port=9333', '--window-position=0,0',
      `--window-size=${Math.round(CFG.screenW * 0.6)},${CFG.screenH}`],
  });
  await callContext.grantPermissions(['microphone', 'camera', 'clipboard-read', 'clipboard-write'], { origin: new URL(CFG.xyneUrl).origin });
  // Skip the "Xyne Spaces should be open" desktop-app handoff (the flag behind its "Always continue in browser").
  await callContext.addInitScript(() => { try { localStorage.setItem('xyne:openInBrowser', 'true'); } catch {} });
  callPage = callContext.pages()[0] || (await callContext.newPage());
  callPage.on('console', (m) => { if (m.type() === 'error') log('[call-page]', m.text().slice(0, 300)); });
}

// Opens `url` in the work window, launching it on first use. Returns where it ended up.
export async function openWork(url) {
  if (!workBrowser) {
    workBrowser = await chromium.launch({
      executablePath: CHROMIUM, headless: false,
      ignoreDefaultArgs: ['--enable-automation'],
      args: [...CHROME_ARGS, '--window-position=0,0', `--window-size=${CFG.screenW},${CFG.screenH}`, '--start-maximized'],
    });
    const context = await workBrowser.newContext({ viewport: null });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);   // Excalidraw drawings are pasted
    workPage = await context.newPage();
  }
  log('[work] opening', url);
  await workPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch((e) => log('[work] goto:', e.message));
  await workPage.bringToFront().catch(() => {});
  return workPage.url();
}

export async function closeBrowsers() {
  await callContext?.close().catch(() => {});
  await workBrowser?.close().catch(() => {});
}
