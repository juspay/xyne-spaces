import * as path from 'node:path';
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  type Page,
  request,
  type Video,
  webkit,
} from '@playwright/test';
import { config } from '@/config';
import { hostResolverRulesArgs, installHostMap } from '@/lib/host-map';
import { gaugeLogger } from '@/lib/logger';
import { type BrowserSession, testContext } from '@/tests/shared/runtime/test-context';
import { SYNC_ENGINE_BRIDGE_SCRIPT } from '@/tests/shared/support/sync-engine-bridge';

type SupportedBrowser = 'chromium' | 'firefox' | 'webkit';
type SupportedBrowserChannel = SupportedBrowser | 'chrome';

interface BrowserPoolEntry {
  browser: Browser;
  browserType: SupportedBrowserChannel;
  inUse: boolean;
}

// Headed host runs reach the Docker stack by its service names (no-op unless XYNE_HOST_MAP is set).
installHostMap();

const browserTypes: Record<SupportedBrowser, BrowserType> = {
  chromium,
  firefox,
  webkit,
};
const browserPool: BrowserPoolEntry[] = [];
const MAIN_BROWSER_NAME = 'default-browser-1';

/**
 * Calls are end-to-end encrypted, and LiveKit loads the call key with WebCrypto, which only
 * exists in a secure context. The Docker stack serves the dashboard over plain http on a
 * non-localhost host (http://dashboard:5173), so Chromium must treat that origin as secure.
 */
function insecureDashboardOrigin(): string | null {
  const url = new URL(config.dashboard.baseUrl);
  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return url.protocol === 'http:' && !isLocalhost ? url.origin : null;
}

/**
 * A clipboard per page, always. The real one is shared by every browser in the run, so
 * parallel scenarios that copy at the same time read each other's text. The app's copy
 * still goes through navigator.clipboard, and the tests read it back with readText().
 */
const TEST_CLIPBOARD_SCRIPT = `(() => {
  let clipboardText = '';

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: async () => clipboardText,
      writeText: async (text) => {
        clipboardText = String(text);
      },
      read: async () => [],
      write: async (items) => {
        clipboardText = '';
        for (const item of items || []) {
          if (item.types?.includes('text/plain')) {
            clipboardText = await (await item.getType('text/plain')).text();
            break;
          }
        }
      },
    },
  });
})();`;

// Neutralises CSS animations/transitions in the app under test so Playwright's
// actionability "element is stable" check never races an entry animation.
// This kills the class of flake where a click lands on a still-animating target
// (e.g. the sidebar "More" overflow popover, which zooms/slides in via
// tailwindcss-animate). Runs before any page script and persists across
// navigations because it is registered as an init script.
const DISABLE_ANIMATIONS_SCRIPT = `(() => {
  const css = \`*, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }\`;
  const inject = () => {
    if (document.getElementById('__test-disable-animations')) {
      return;
    }
    const style = document.createElement('style');
    style.id = '__test-disable-animations';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  };
  inject();
  // head may not exist yet at init time — re-run once the DOM is parsed.
  // Guard so re-executions of this init script don't stack duplicate listeners.
  if (!document.__testDisableAnimationsHooked) {
    document.__testDisableAnimationsHooked = true;
    document.addEventListener('DOMContentLoaded', inject);
  }
})();`;

export function isMainSession(sessionName: string): boolean {
  return sessionName === MAIN_BROWSER_NAME;
}

async function acquireBrowserEntry(
  browserTypeName: SupportedBrowserChannel
): Promise<BrowserPoolEntry> {
  const availableEntry = browserPool.find(
    (entry) => !entry.inUse && entry.browserType === browserTypeName
  );

  if (availableEntry) {
    if (!availableEntry.browser.isConnected()) {
      gaugeLogger.warn('Removing dead browser from pool', { browserType: browserTypeName });
      await availableEntry.browser.close().catch(() => {});
      browserPool.splice(browserPool.indexOf(availableEntry), 1);
    } else {
      availableEntry.inUse = true;
      gaugeLogger.info('Reusing idle browser from pool', { browserType: browserTypeName });
      return availableEntry;
    }
  }

  const browserLauncher = browserTypeName === 'chrome' ? chromium : browserTypes[browserTypeName];
  const secureOrigin =
    browserTypeName === 'firefox' || browserTypeName === 'webkit'
      ? null
      : insecureDashboardOrigin();

  const browser: Browser = await browserLauncher.launch({
    headless: config.headless,
    args: [
      '--disable-crash-reporter',
      '--disable-in-process-stack-traces',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      // Additional flags to prevent crashes
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--metrics-recording-only',
      '--disable-default-apps',
      '--mute-audio',
      '--no-first-run',
      '--disable-setuid-sandbox',
      '--disable-accelerated-2d-canvas',
      '--disable-web-security', // For test environment
      '--js-flags=--max-old-space-size=4096', // Increase V8 heap size
      ...(secureOrigin ? [`--unsafely-treat-insecure-origin-as-secure=${secureOrigin}`] : []),
      // Headed host runs: the stack's service names resolve to the host (lib/host-map).
      ...(secureOrigin ? hostResolverRulesArgs() : []),
    ],
    ...(browserTypeName === 'chrome' ? { channel: 'chrome' } : {}),
    // The headless shell ignores --unsafely-treat-insecure-origin-as-secure; full Chromium honours it.
    ...(browserTypeName === 'chromium' && secureOrigin ? { channel: 'chromium' } : {}),
  });

  const entry: BrowserPoolEntry = {
    browser,
    browserType: browserTypeName,
    inUse: true,
  };

  browserPool.push(entry);

  return entry;
}

export interface RecordedVideo {
  sessionName: string;
  video: Video;
}

// Every page opened while recording, in open order — including tabs/popups that
// close and sessions released mid-scenario — so the whole flow is kept.
let recordedVideos: RecordedVideo[] = [];

function getVideoDirectory(): string {
  return path.join(process.env.XYNE_RUN_ARTIFACT_DIR ?? 'reports', 'videos');
}

// Saves the videos recorded since the last call and returns their paths. Videos
// are finalized only after their context closes, so call this after the sessions
// are reset. Renames Playwright's random file names to
// <status>-<label>-<HHMMSS>-<nn>-<session>.webm: the time keeps retries of the
// same scenario apart, nn is the order pages opened.
export async function saveRecordedVideos(label: string, isFailing: boolean): Promise<string[]> {
  const videos = recordedVideos;
  recordedVideos = [];
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const status = isFailing ? 'FAILED' : 'passed';
  const time = new Date().toISOString().slice(11, 19).replace(/:/g, '');
  const savedPaths: string[] = [];
  for (const [index, { sessionName, video }] of videos.entries()) {
    const order = String(index + 1).padStart(2, '0');
    const target = path.join(
      getVideoDirectory(),
      `${status}-${slug}-${time}-${order}-${sessionName}.webm`
    );
    try {
      await video.saveAs(target);
      await video.delete();
      savedPaths.push(target);
    } catch (error) {
      gaugeLogger.warn('Failed to save recorded video', { target, error: String(error) });
    }
  }
  return savedPaths;
}

async function buildSession(
  sessionName: string,
  width: number,
  height: number,
  browserTypeName: SupportedBrowserChannel
): Promise<BrowserSession> {
  const entry = await acquireBrowserEntry(browserTypeName);

  const isChromium = browserTypeName === 'chromium' || browserTypeName === 'chrome';
  const context: BrowserContext = await entry.browser.newContext({
    viewport: {
      width,
      height,
    },
    baseURL: config.dashboard.baseUrl,
    // Ask the app to skip motion. Covers framer-motion / anything gated behind
    // prefers-reduced-motion; the DISABLE_ANIMATIONS_SCRIPT below covers the
    // rest (raw CSS animations/transitions).
    reducedMotion: 'reduce',
    ...(config.recordVideo
      ? { recordVideo: { dir: getVideoDirectory(), size: { width, height } } }
      : {}),
    ...(isChromium
      ? { permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'] }
      : {}),
  });

  context.setDefaultTimeout(config.timeout);

  if (config.recordVideo) {
    context.on('page', (newPage) => {
      const video = newPage.video();
      if (video) recordedVideos.push({ sessionName, video });
    });
  }

  // Polyfill crypto.randomUUID for insecure-origin targets (http://<bare-host> like
  // the Docker dashboard:5173 isn't a secure context), where it's undefined and app
  // init throws. Provide a spec-compliant v4 fallback.
  await context.addInitScript(`
    (() => {
      const c = globalThis.crypto;
      if (c && typeof c.randomUUID !== 'function' && typeof c.getRandomValues === 'function') {
        Object.defineProperty(c, 'randomUUID', {
          configurable: true, writable: true,
          value: () => {
            const b = c.getRandomValues(new Uint8Array(16));
            b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
            const h = Array.from(b, (x) => x.toString(16).padStart(2, '0'));
            return h[0]+h[1]+h[2]+h[3]+'-'+h[4]+h[5]+'-'+h[6]+h[7]+'-'+h[8]+h[9]+'-'+h[10]+h[11]+h[12]+h[13]+h[14]+h[15];
          },
        });
      }
    })();
  `);

  // Inject the sync engine bridge before any page script runs.
  // This monitors WebSocket activity so tests can deterministically
  // wait for the sync engine to finish syncing mutations to the backend.
  await context.addInitScript(SYNC_ENGINE_BRIDGE_SCRIPT);
  await context.addInitScript(TEST_CLIPBOARD_SCRIPT);
  await context.addInitScript(DISABLE_ANIMATIONS_SCRIPT);

  // Every context is a fresh profile, so the "open in desktop app" interstitial
  // (openInDesktopApp.ts) would cover the page on each full load and intercept
  // clicks. Opt out the way a user does: "Always continue in browser".
  await context.addInitScript(`window.localStorage.setItem('xyne:openInBrowser', 'true');`);

  const page: Page = await context.newPage();

  return {
    browser: entry.browser,
    context,
    page,
    browserType: browserTypeName,
    viewportWidth: width,
    viewportHeight: height,
  };
}

export async function ensureNamedBrowserSession(
  name: string,
  width: number,
  height: number,
  browserTypeName: SupportedBrowserChannel = 'chromium'
): Promise<void> {
  const existingSession = testContext.sessions.get(name);

  if (existingSession) {
    if (existingSession.viewportWidth !== width || existingSession.viewportHeight !== height) {
      await releaseSession(name);
      const session = await buildSession(name, width, height, browserTypeName);
      testContext.sessions.set(name, session);
      testContext.activeSessionName = name;
      return;
    }

    testContext.activeSessionName = name;
    return;
  }

  const session = await buildSession(name, width, height, browserTypeName);
  testContext.sessions.set(name, session);
  testContext.activeSessionName = name;
}

async function releaseBrowserIfIdle(browser: Browser): Promise<void> {
  const poolIndex = browserPool.findIndex((entry) => entry.browser === browser);
  if (poolIndex === -1) {
    return;
  }

  browserPool[poolIndex].inUse = false;

  const hasOtherContexts = browserPool[poolIndex].browser.contexts().length > 0;
  if (!hasOtherContexts) {
    await browserPool[poolIndex].browser.close();
    browserPool.splice(poolIndex, 1);
  }
}

async function releaseSession(name: string): Promise<void> {
  const session = testContext.sessions.get(name);
  if (!session) {
    return;
  }

  testContext.sessions.delete(name);
  await session.context.close();
  await releaseBrowserIfIdle(session.browser);
}

export async function ensureBrowserSession(
  width: number,
  height: number,
  browserTypeName: SupportedBrowserChannel = 'chromium'
): Promise<void> {
  const defaultName = MAIN_BROWSER_NAME;
  const existingSession = testContext.sessions.get(defaultName);

  if (existingSession) {
    if (existingSession.browserType !== browserTypeName) {
      throw new Error(
        `Active session uses "${existingSession.browserType}", but "${browserTypeName}" was requested. Release the current session first.`
      );
    }

    if (existingSession.viewportWidth !== width || existingSession.viewportHeight !== height) {
      await releaseSession(defaultName);
      const session = await buildSession(defaultName, width, height, browserTypeName);
      testContext.sessions.set(defaultName, session);
      testContext.activeSessionName = defaultName;
      return;
    }

    testContext.activeSessionName = defaultName;
    return;
  }

  const session = await buildSession(defaultName, width, height, browserTypeName);
  testContext.sessions.set(defaultName, session);
  testContext.activeSessionName = defaultName;
}

export async function releaseAllBrowserSessions(): Promise<void> {
  const entries = [...testContext.sessions.entries()];

  const browsersToRelease: Set<Browser> = new Set();
  for (const [, session] of entries) {
    await session.context.close();
    browsersToRelease.add(session.browser);
  }

  for (const browser of browsersToRelease) {
    await releaseBrowserIfIdle(browser);
  }

  testContext.sessions.clear();
  testContext.activeSessionName = null;
}

export async function resetAllBrowserSessionsForReuse(): Promise<void> {
  const entries = [...testContext.sessions.entries()];

  const browsersToKeepAlive: Set<Browser> = new Set();
  const browsersToClose: Set<Browser> = new Set();

  for (const [name, session] of entries) {
    await session.context.close().catch((error: unknown) => {
      gaugeLogger.warn('Failed to close context during session reset', {
        sessionName: name,
        error: String(error),
      });
    });

    if (isMainSession(name)) {
      browsersToKeepAlive.add(session.browser);
    } else {
      browsersToClose.add(session.browser);
    }
  }

  // Handle main browsers: keep alive in pool, check connectivity
  for (const browser of browsersToKeepAlive) {
    const poolIndex = browserPool.findIndex((entry) => entry.browser === browser);
    if (poolIndex === -1) continue;

    if (!browser.isConnected()) {
      gaugeLogger.warn('Removing dead main browser from pool', {
        browserType: browserPool[poolIndex].browserType,
      });
      await browser.close().catch(() => {});
      browserPool.splice(poolIndex, 1);
      continue;
    }

    browserPool[poolIndex].inUse = false;
  }

  // Handle temp browsers: close and remove from pool
  // IMPORTANT: Collect indices to splice in REVERSE order to avoid index shift
  const tempBrowserIndices: number[] = [];
  for (const browser of browsersToClose) {
    const poolIndex = browserPool.findIndex((entry) => entry.browser === browser);
    if (poolIndex !== -1) {
      const closedBrowserType = browserPool[poolIndex].browserType;
      await browser.close().catch(() => {});
      tempBrowserIndices.push(poolIndex);
      gaugeLogger.info('Closed temp browser and removed from pool', {
        browserType: closedBrowserType,
      });
    }
  }

  // Splice in reverse order to maintain correct indices
  for (const index of tempBrowserIndices.sort((a, b) => b - a)) {
    browserPool.splice(index, 1);
  }

  testContext.sessions.clear();
  testContext.activeSessionName = null;
}

export async function closeAllBrowserSessions(): Promise<void> {
  await releaseAllBrowserSessions();

  for (const entry of browserPool) {
    await entry.browser.close();
  }

  browserPool.length = 0;
}

export async function ensureApiRequestContext(): Promise<APIRequestContext> {
  if (testContext.apiRequestContext) {
    return testContext.apiRequestContext;
  }

  testContext.apiRequestContext = await request.newContext({
    baseURL: config.backend.baseUrl,
    extraHTTPHeaders: {
      Accept: 'application/json',
    },
  });

  return testContext.apiRequestContext;
}

export async function disposeApiRequestContext(): Promise<void> {
  if (!testContext.apiRequestContext) {
    return;
  }

  await testContext.apiRequestContext.dispose();
  testContext.apiRequestContext = null;
}
