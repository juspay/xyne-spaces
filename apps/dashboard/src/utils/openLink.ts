import { isElectronApp, isSdlcWindow, isStandaloneWindow } from './electronApp';
import { detectReactNativeWebView, reactNativeBridge } from './reactNativeBridge';
import { browserPanelActor } from '../machines/browserPanelMachine';
import { isCallWindowRoute } from './callWindow';
import { logger, Event } from './logger';
import { openUrlInArtifactPanel } from './artifactOpenMode';
import { isScriptUrl } from './safeUrl';

const LINK_OPEN_EXTERNAL_KEY = 'xyne:link-open-external-default';

const listeners = new Set<() => void>();
const notify = (): void => {
  listeners.forEach(l => l());
};

export const subscribeLinkOpenPref = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const getLinkOpenExternalDefault = (): boolean =>
  localStorage.getItem(LINK_OPEN_EXTERNAL_KEY) !== 'false';

// Only the main window may write browser settings (Electron rejects any other
// sender), and it syncs on load. Detached windows (the call window, SDLC) share
// its localStorage, so they have nothing to add.
const syncLinkOpenPrefToMain = (value: boolean): void => {
  if (!isElectronApp() || isStandaloneWindow() || isSdlcWindow()) return;
  window.electronAPI
    ?.setBrowserSettings?.({ openLinksExternally: value })
    ?.catch?.((error: unknown) => {
      logger.warn(Event.FRONTEND_ERROR, {
        type: 'browser_settings_sync_failed',
        message: 'Could not sync the open-links preference to the desktop app',
        error,
      });
    });
};

syncLinkOpenPrefToMain(getLinkOpenExternalDefault());

export const setLinkOpenExternalDefault = (value: boolean): void => {
  localStorage.setItem(LINK_OPEN_EXTERNAL_KEY, String(value));
  syncLinkOpenPrefToMain(value);
  notify();
};

type MouseLike = Pick<MouseEvent, 'metaKey' | 'ctrlKey'>;

export interface OpenLinkOpts {
  force?: 'in-app' | 'external';
}

export const linkOpenPrefIsRelevant = (): boolean => isElectronApp() || detectReactNativeWebView();

const wantsExternal = (event?: MouseLike | null, opts?: OpenLinkOpts): boolean => {
  const externalDefault = getLinkOpenExternalDefault();
  const modifier = !!(event?.metaKey || event?.ctrlKey);

  return opts?.force ? opts.force === 'external' : externalDefault !== modifier;
};

// Where the link actually lands: the in-app panel only exists in Electron, so off
// it both branches of openLink end up in the system browser.
export const resolveLinkTarget = (
  event?: MouseLike | null,
  opts?: OpenLinkOpts,
): 'external' | 'in-app' =>
  !wantsExternal(event, opts) && isElectronApp() ? 'in-app' : 'external';

export const openLink = (url: string, event?: MouseLike | null, opts?: OpenLinkOpts): void => {
  if (isScriptUrl(url)) return;
  const wantExternal = wantsExternal(event, opts);
  const modifier = !!(event?.metaKey || event?.ctrlKey);

  logger.info(modifier ? Event.BROWSER_LINK_CMD_CLICK : Event.BROWSER_LINK_CLICK, {
    url,
    openedIn: resolveLinkTarget(event, opts),
  });

  if (wantExternal) {
    openExternal(url);
  } else {
    openInApp(url);
  }
};

const openExternal = (url: string): void => {
  if (isElectronApp() && window.electronAPI?.openExternal) {
    window.electronAPI.openExternal(url);
    return;
  }
  if (detectReactNativeWebView() && reactNativeBridge.isAvailable()) {
    if (reactNativeBridge.openExternalUrl(url)) return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};

const openInApp = (url: string): void => {
  if (openUrlInArtifactPanel(url)) return;
  // The browser panel is mounted by the main window only. A window an SDLC item
  // opened in has this actor with no panel behind it, so sending to it would
  // drop the link on the floor. window.open reaches Electron's window-open
  // handler instead, which applies the user's open-externally setting.
  // The call window has no panel either; Electron forwards its window.open to
  // the main window's.
  if (isElectronApp() && !isSdlcWindow() && !isCallWindowRoute()) {
    const { browserPanelState } = browserPanelActor.getSnapshot().context;
    if (browserPanelState === 'open') {
      browserPanelActor.send({ type: 'OPEN_URLS', urls: [url] });
    } else {
      browserPanelActor.send({ type: 'OPEN', urls: [url] });
    }
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};
