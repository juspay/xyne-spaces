/**
 * Approving the desktop app from the system browser. Electron can't use the person's passkey, so
 * when Claw needs this app approved it asks for a link: the app shows a code, the person opens
 * /link-device in their signed-in browser, types the code and approves with their passkey,
 * and the app collects its device (packages/xyne-claw-shared/browser/device.ts, linkRequest /
 * linkRedeem). ClawDesktopLinkHost shows the dialog for whatever state this module is in.
 */
import { API_BASE_URL } from '../../config';
import { HttpError } from '../../../../../packages/xyne-claw-shared/browser/device';
import { logger, Event as LogEvent } from '../../utils/logger';
import { CLAW_LINK_DEVICE_PATH } from '../../utils/pendingLinkDevice';

export { CLAW_LINK_DEVICE_PATH };
const POLL_MS = 2000;

export type ClawDesktopLinkState =
  | { step: 'idle' }
  | { step: 'starting' }
  | { step: 'waiting'; requestId: string; code: string; label: string; expiresAt: number }
  | { step: 'expired' }
  | { step: 'failed' };

/** How the desktop asks for and collects its link (clawDevice.ts binds these to claw-auth). */
export interface ClawDesktopLinkClient {
  request: (device: {
    label: string;
    platform: string;
  }) => Promise<{ requestId: string; code: string; expiresAt: number }>;
  redeem: (requestId: string) => Promise<'pending' | 'approved'>;
}

let state: ClawDesktopLinkState = { step: 'idle' };
const listeners = new Set<() => void>();
let run: {
  client: ClawDesktopLinkClient;
  finish: (approved: boolean) => void;
  promise: Promise<boolean>;
} | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Bumped on each new request and on cancel, so a poll from an old one does nothing. */
let attempt = 0;

const setState = (next: ClawDesktopLinkState): void => {
  state = next;
  listeners.forEach(l => l());
};

export const subscribeClawDesktopLink = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const getClawDesktopLinkState = (): ClawDesktopLinkState => state;

/** `ABCDEFGH` → `ABCD-EFGH`. */
export const formatLinkCode = (code: string): string => {
  const plain = code.replace(/-/g, '').toUpperCase();
  return plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
};

const OS_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** This desktop app's OS, as the approving browser shows it. */
export function desktopPlatform(): string {
  const platform = window.electronAPI?.platform;
  if (platform && OS_NAMES[platform]) return OS_NAMES[platform];
  const ua = navigator.userAgent;
  return /Mac OS X/.test(ua)
    ? 'macOS'
    : /Windows/.test(ua)
      ? 'Windows'
      : /Linux/.test(ua)
        ? 'Linux'
        : 'desktop';
}

/** What Settings → Devices and the approving browser call this app: "Xyne desktop · macOS". */
export const desktopLabel = (): string => `Xyne desktop · ${desktopPlatform()}`;

/**
 * The web app's origin, where the person's passkeys live. The bundled desktop UI is served from
 * its own scheme (xyne-spaces://), so there it is the deployment's backend host.
 */
function webOrigin(): string {
  const { protocol, origin } = window.location;
  if (protocol === 'http:' || protocol === 'https:') return origin;
  return new URL(API_BASE_URL).origin;
}

/** The browser page that approves `requestId`. */
export const clawLinkDeviceUrl = (requestId: string): string =>
  `${webOrigin()}${CLAW_LINK_DEVICE_PATH}?request=${encodeURIComponent(requestId)}`;

const stopPolling = (): void => {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
};

const gone = (err: unknown): boolean =>
  err instanceof HttpError && (err.status === 404 || err.status === 410);

async function start(): Promise<void> {
  if (!run) return;
  const { client } = run;
  const mine = ++attempt;
  stopPolling();
  setState({ step: 'starting' });
  const label = desktopLabel();
  let link: Awaited<ReturnType<ClawDesktopLinkClient['request']>>;
  try {
    link = await client.request({ label, platform: desktopPlatform() });
  } catch (err) {
    if (mine !== attempt) return;
    logger.warn(LogEvent.FRONTEND_ERROR, {
      type: 'claw_device',
      message: '[claw-device] desktop link request failed',
      context: [String(err)],
    });
    setState({ step: 'failed' });
    return;
  }
  if (mine !== attempt) return;
  setState({
    step: 'waiting',
    requestId: link.requestId,
    code: link.code,
    label,
    expiresAt: link.expiresAt,
  });

  const poll = async (): Promise<void> => {
    if (mine !== attempt) return;
    if (Date.now() / 1000 > link.expiresAt) {
      setState({ step: 'expired' });
      return;
    }
    try {
      if ((await client.redeem(link.requestId)) === 'approved') {
        if (mine === attempt) finish(true);
        return;
      }
    } catch (err) {
      if (mine !== attempt) return;
      if (gone(err)) {
        setState({ step: 'expired' });
        return;
      }
      if (err instanceof HttpError && err.status === 403) {
        setState({ step: 'failed' });
        return;
      }
      // Anything else (offline for a moment): ask again on the next tick.
    }
    if (mine === attempt) timer = setTimeout(() => void poll(), POLL_MS);
  };
  timer = setTimeout(() => void poll(), POLL_MS);
}

function finish(approved: boolean): void {
  attempt++;
  stopPolling();
  const current = run;
  run = null;
  setState({ step: 'idle' });
  current?.finish(approved);
}

/**
 * Show the link dialog and wait for the browser to approve this desktop app. Resolves true once
 * approved (this app's device is then kept), false when the person cancels. One at a time: a
 * second caller waits on the same link.
 */
export function linkClawDesktop(client: ClawDesktopLinkClient): Promise<boolean> {
  if (run) return run.promise;
  let resolve!: (approved: boolean) => void;
  const promise = new Promise<boolean>(r => {
    resolve = r;
  });
  run = { client, finish: resolve, promise };
  void start();
  return promise;
}

/** Ask for a new code (after one expired or failed). */
export const restartClawDesktopLink = (): void => {
  void start();
};

/** Stop waiting; the action that asked for the approval fails as cancelled. */
export const cancelClawDesktopLink = (): void => {
  finish(false);
};
