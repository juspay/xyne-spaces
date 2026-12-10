import log from 'electron-log/main';
import { onOrgActivated, orgBrowserTabsSession } from '../org/org-context';

/**
 * Outside sites in the in-app browsers see a plain Chrome user agent. Electron's own
 * names the app and "Electron", and some sign-ins — Google's above all — refuse a
 * browser that says so ("This browser or app may not be secure"), even with the
 * reader's own browser sessions imported. Xyne's own pages keep their jar and their
 * handling (request-interceptor.ts); only each organization's `persist:browser-tabs`
 * changes here.
 */
export function setupBrowserTabsUserAgent(): void {
  onOrgActivated(applyBrowserTabsUserAgent);
}

function applyBrowserTabsUserAgent(): void {
  const chromeMajor = (process.versions.chrome ?? '').split('.')[0];
  if (!chromeMajor) return;
  const platform =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'win32'
        ? 'Windows NT 10.0; Win64; x64'
        : 'X11; Linux x86_64';
  // Chrome itself reports only its major version, the rest as zeros.
  const userAgent = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
  orgBrowserTabsSession().setUserAgent(userAgent);
  log.info('[BrowserTabs] User agent set for outside sites');
}
