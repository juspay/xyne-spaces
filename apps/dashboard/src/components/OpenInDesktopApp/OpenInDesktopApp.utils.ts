import { DEEP_LINK_PROTOCOL } from '@/config';
import { isElectronApp } from '@/utils/electronApp';
import { readStorage, removeStorage, writeStorage } from '@/utils/safeStorage';

const ATTEMPTED_KEY = 'xyne:deeplinkAttempted';
const OPEN_IN_BROWSER_KEY = 'xyne:openInBrowser';

const EXCLUDED_FIRST_SEGMENTS = new Set([
  'login',
  'logout',
  'auth',
  'oauth',
  'sdk-sso',
  'approve-device',
  'signup',
  'invite',
  'v2',
  'newWindow',
  'error',
]);

function isDeepLinkableRoute(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  const [firstSegment] = segments;
  if (!firstSegment || EXCLUDED_FIRST_SEGMENTS.has(firstSegment)) return false;
  return segments.length >= 2;
}

export function getDesktopDeepLink(): string | null {
  const { protocol, pathname, search, hash } = window.location;
  if (isElectronApp() || protocol.startsWith('xyne-spaces')) return null;
  if (readStorage('localStorage', OPEN_IN_BROWSER_KEY) === 'true') return null;
  if (readStorage('sessionStorage', ATTEMPTED_KEY) === 'true') return null;
  if (!isDeepLinkableRoute(pathname)) return null;
  return `${DEEP_LINK_PROTOCOL}://${pathname.replace(/^\//, '')}${search}${hash}`;
}

export function markDesktopHandoffAttempted(): void {
  writeStorage('sessionStorage', ATTEMPTED_KEY, 'true');
}

export function saveOpenInBrowserPreference(enabled: boolean): void {
  if (enabled) writeStorage('localStorage', OPEN_IN_BROWSER_KEY, 'true');
  else removeStorage('localStorage', OPEN_IN_BROWSER_KEY);
}
