// The work window: a full-screen Chromium on the sandbox's virtual screen where Ming opens pages and
// Excalidraw. It is the only window on that screen, so it is what Ming's screen share shows
// (../livekit/screen.js captures the whole screen). The call itself needs no browser.
import { chromium } from 'playwright-core';
import { CFG } from './config.js';
import { log } from './util.js';

const CHROMIUM = '/usr/bin/chromium';
const CHROME_ARGS = [
  '--no-sandbox', '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-features=Translate,MediaRouter',
  '--password-store=basic',
];

// Live bindings: other modules import these and always see the current page.
export let workBrowser, workPage;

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
  await workBrowser?.close().catch(() => {});
}
