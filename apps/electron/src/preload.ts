const { contextBridge, ipcRenderer } = require('electron');

// Preload runs in the renderer, but the electron tsconfig omits the DOM lib.
// Declare the minimal `window` surface the origin check actually reads.
declare const window: {
  location: { protocol: string; hostname: string; origin: string };
};

/** How many of the app's listeners want browser keys; the desktop app takes them while any do. */
let browserCommandListeners = 0;

interface RecordingPillState {
  startTime: number;
  paused: boolean;
  pauseStartedAt: number | null;
  accumulatedPausedMs: number;
}

// ── Renderer trust boundary ────────────────────────────────────────────────
// This preload injects a *privileged* IPC bridge: mTLS key generation,
// certificate storage, cookie/session control, screen recording, native file
// access, app reload, and more. It is attached to the main window, the
// certificate-health-check window, and the local popup windows (meeting popup,
// recording pill) — all of which load first-party Xyne content or bundled
// file:// assets.
//
// If the renderer is ever navigated to — or embeds a sub-frame of — an
// untrusted origin (open redirect, malicious link, compromised sub-resource),
// that origin must NOT inherit this bridge. We therefore gate exposure on a
// strict first-party origin allowlist. An untrusted frame simply never gets
// `window.electronAPI`, so it cannot reach any privileged IPC channel.
//
// The deployment's first-party hosts (FIRST_PARTY_HOSTS in app/config.ts) come
// over sync IPC: this preload is sandboxed and cannot require that module. The
// matching mirrors isFirstPartyHostname() there.
function firstPartyHosts(): string[] {
  try {
    const hosts: unknown = ipcRenderer.sendSync('get-first-party-hosts');
    return Array.isArray(hosts) ? hosts.filter((host): host is string => typeof host === 'string') : [];
  } catch {
    return [];
  }
}
function isFirstPartyHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return firstPartyHosts().some((entry) =>
    entry.startsWith('.') ? host === entry.slice(1) || host.endsWith(entry) : host === entry,
  );
}
function isTrustedOrigin(): boolean {
  try {
    const { protocol, hostname } = window.location;
    // Bundled UI custom scheme: xyne-spaces / xyne-spaces-dev / xyne-spaces-sandbox
    if (protocol.startsWith('xyne-spaces')) return true;
    // Bundled local HTML: loading/error pages, meeting popup, recording pill, recorder
    if (protocol === 'file:') return true;
    // First-party Xyne web app + auth origins of this deployment
    if (protocol === 'https:' && isFirstPartyHostname(hostname)) {
      return true;
    }
    // Local development
    if ((protocol === 'http:' || protocol === 'https:') && (hostname === 'localhost' || hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}


interface ElectronAuthData {
  workspaces: { id: string; name: string; role: string }[];
  email: string;
  name: string;
  picture?: string;
  userExistsButRemoved: boolean;
  user?: { id: string; email: string; workspaceId: string };
  isNewUser?: boolean;
  selfDmChannelId?: string | null;
  landingChannelId?: string | null;
  accessTokenExpiresAt?: number;
}

const electronAPI = {
  openExternal: (url: string) => {
    ipcRenderer.send('open-external', url);
  },

  // Get absolute path to webview preload script
  getWebviewPreloadPath: (): string => {
    return ipcRenderer.sendSync('get-webview-preload-path');
  },

  clearAllCookies: () => {
    ipcRenderer.send('clear-all-cookies');
  },

  // Mirrors the main session's Xyne cookies into the `persist:xyne-spaces`
  // partition (used only by Xyne-origin tabs inside the browser panel) so the
  // panel inherits the main-app sign-in. Safe to call with any Xyne URL —
  // cookie domain/sameSite attributes are preserved and enforced by Chromium.
  syncXyneCookiesToBrowserPanel: (url: string): Promise<void> => {
    return ipcRenderer.invoke('sync-xyne-cookies-to-browser-panel', url);
  },

  setBadgeCount: (count: number) => {
    ipcRenderer.send('set-badge-count', count);
  },

  showNotification: (data: { title: string; body: string; actionUrl?: string; workspaceId?: string }) => {
    ipcRenderer.send('show-notification', data);
  },

  focusApp: () => {
    ipcRenderer.send('focus-app');
  },

  showCallNotification: (data: {
    callId: string;
    callerName: string;
    callerEmail: string;
    callType: 'AUDIO' | 'VIDEO';
    callerPicture?: string;
    body?: string;
    silent?: boolean;
  }) => {
    ipcRenderer.send('show-call-notification', data);
  },

  closeCallNotification: (callId: string) => {
    ipcRenderer.send('close-call-notification', callId);
  },

  onCallNotificationClicked: (callback: (data: { callId: string }) => void) => {
    const listener = (_event: unknown, data: { callId: string }) => callback(data);
    ipcRenderer.on('call-notification-clicked', listener);
    return () => ipcRenderer.removeListener('call-notification-clicked', listener);
  },

  onCallAction: (callback: (data: { callId: string; action: 'accept' | 'reject' }) => void) => {
    const listener = (_event: unknown, data: { callId: string; action: 'accept' | 'reject' }) => callback(data);
    ipcRenderer.on('call-action', listener);
    return () => ipcRenderer.removeListener('call-action', listener);
  },

  onNavigateTo: (callback: (url: string, workspaceId?: string) => void) => {
    const listener = (_event: unknown, url: string, workspaceId?: string) => callback(url, workspaceId);
    ipcRenderer.on('navigate-to', listener);
    return () => ipcRenderer.removeListener('navigate-to', listener);
  },
  deepLinkScheme: (): string | undefined => {
    try {
      const scheme: unknown = ipcRenderer.sendSync('get-deep-link-scheme');
      return typeof scheme === 'string' ? scheme : undefined;
    } catch {
      return undefined;
    }
  },
  onClawOAuthFinish: (callback: (handback: { id: string; proof: string }) => void) => {
    const listener = (_event: unknown, handback: { id: string; proof: string }) => callback(handback);
    ipcRenderer.on('claw-oauth-finish', listener);
    return () => ipcRenderer.removeListener('claw-oauth-finish', listener);
  },
  onBrowserNewTab: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('browser-new-tab', listener);
    return () => ipcRenderer.removeListener('browser-new-tab', listener);
  },
  onBrowserFindInPage: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('browser-find-in-page', listener);
    return () => ipcRenderer.removeListener('browser-find-in-page', listener);
  },

  onNavigateToTicketThread: (callback: (data: { ticketId: string }) => void) => {
    const listener = (_event: unknown, data: { ticketId: string }) => callback(data);
    ipcRenderer.on('navigate-to-ticket-thread', listener);
    return () => ipcRenderer.removeListener('navigate-to-ticket-thread', listener);
  },

  onAppWindowLimitReached: (callback: (limit: number) => void) => {
    const listener = (_event: unknown, limit: number) => callback(limit);
    ipcRenderer.on('app-window-limit-reached', listener);
    return () => ipcRenderer.removeListener('app-window-limit-reached', listener);
  },

  /** Moves focus off an embedded <webview> guest and back to the app. */
  focusHostWebContents: (): Promise<void> => ipcRenderer.invoke('focus-host-webcontents'),

  onOpenInBrowserPanel: (
    callback: (url: string, sourceWebContentsId?: number, disposition?: string) => void,
  ) => {
    const listener = (
      _event: unknown,
      url: string,
      sourceWebContentsId?: number,
      disposition?: unknown,
    ) => callback(url, sourceWebContentsId, typeof disposition === 'string' ? disposition : undefined);
    ipcRenderer.on('open-in-browser-panel', listener);
    return () => ipcRenderer.removeListener('open-in-browser-panel', listener);
  },

  onLinkOpenedExternal: (callback: (url: string) => void) => {
    const listener = (_event: unknown, url: string) => callback(url);
    ipcRenderer.on('link-opened-external', listener);
    return () => ipcRenderer.removeListener('link-opened-external', listener);
  },

  onReloadActiveBrowserTab: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('reload-active-browser-tab', listener);
    return () => ipcRenderer.removeListener('reload-active-browser-tab', listener);
  },

  onRecordingSystemSuspend: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('recording:system-suspend', listener);
    return () => ipcRenderer.removeListener('recording:system-suspend', listener);
  },

  onRecordingStopForTeardown: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('recording:stop-for-teardown', listener);
    return () => ipcRenderer.removeListener('recording:stop-for-teardown', listener);
  },

  onCallStopForTeardown: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('call:stop-for-teardown', listener);
    return () => ipcRenderer.removeListener('call:stop-for-teardown', listener);
  },

  onRecordingResumeRequest: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('recording:resume-requested', listener);
    return () => ipcRenderer.removeListener('recording:resume-requested', listener);
  },

  onRecordingPauseRequest: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('recording:pause-requested', listener);
    return () => ipcRenderer.removeListener('recording:pause-requested', listener);
  },

  onAuthSuccess: (callback: (data?: ElectronAuthData) => void) => {
    const listener = (_event: unknown, data?: ElectronAuthData) => callback(data);
    ipcRenderer.on('auth:success', listener);
  },

  onMTLSAuthSuccess: (callback: (data?: ElectronAuthData) => void) => {
    const listener = (_event: unknown, data?: ElectronAuthData) => callback(data);
    ipcRenderer.on('auth:mtls-success', listener);
  },

  onTokenExpired: (callback: (payload?: { url?: string; resourceType?: string }) => void) => {
    ipcRenderer.on(
      'auth:token-expired',
      (_event: unknown, payload?: { url?: string; resourceType?: string }) => callback(payload),
    );
  },
  showBrowserView: (config: {
    url: string;
    userAgent: string;
    bounds: { x: number; y: number; width: number; height: number };
  }) => {
    ipcRenderer.send('show-browser-view', config);
  },
  hideBrowserView: () => {
    ipcRenderer.send('hide-browser-view');
  },
  reloadApp: () => {
    ipcRenderer.send('reload-app');
  },
  toggleCompactMode: () => {
    ipcRenderer.send('toggle-compact-mode');
  },
  onWindowModeChanged: (callback: (data: { compact: boolean }) => void) => {
    const listener = (_event: unknown, data: { compact: boolean }) => callback(data);
    ipcRenderer.on('window-mode-changed', listener);
    return () => ipcRenderer.removeListener('window-mode-changed', listener);
  },
  updateBrowserViewBounds: (data: { bounds: Electron.Rectangle }) =>
    ipcRenderer.send('update-browser-view-bounds', data),
  generateKeys: (label: string) => ipcRenderer.invoke('generate-keys', label),
  generateCSR: (label: string, subjectCN: string) => ipcRenderer.invoke('generate-csr', label, subjectCN),
  storeCertificate: (pem: string) => ipcRenderer.invoke('store-certificate', pem),
  deleteKeys: (commonName: string) => ipcRenderer.invoke('delete-keys', commonName),
  reEnrollDevice: () => ipcRenderer.invoke('re-enroll-device'),
  checkKeys: (commonName: string) => ipcRenderer.invoke('check-keys', commonName),
  getDeviceInfo: () => ipcRenderer.invoke('get-device-info'),
  setUserEmail: (email: string) => ipcRenderer.send('set-user-email', email),
  getClientSessionId: () => ipcRenderer.invoke('logger:get-client-session-id'),

  // Transit encryption keys, one per workspace, held by the main process (Secure Enclave on
  // macOS): the page gets only public keys and ECDH results with the encryption service's
  // public keys.
  transitKey: {
    // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
    getPublicKey: (): Promise<Uint8Array> => ipcRenderer.invoke('transit-key:get-public-key'),
    // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
    deriveSharedSecret: (serverPoint: Uint8Array): Promise<Uint8Array> =>
      ipcRenderer.invoke('transit-key:derive', serverPoint),
    getScopedPublicKey: (scope: string): Promise<Uint8Array> =>
      ipcRenderer.invoke('transit-key:get-scoped-public-key', scope),
    deriveScopedSharedSecret: (scope: string, serverPoint: Uint8Array): Promise<Uint8Array> =>
      ipcRenderer.invoke('transit-key:derive-scoped', scope, serverPoint),
    clearScopedKeys: (): Promise<void> => ipcRenderer.invoke('transit-key:clear-scoped'),
  },

  // Browser Settings APIs
  getBrowserSettings: () => ipcRenderer.invoke('get-browser-settings'),
  setBrowserSettings: (settings: any) => ipcRenderer.invoke('set-browser-settings', settings),
  clearSiteData: () => ipcRenderer.invoke('clear-site-data'),
  captureAppWindow: (maxWidth?: number) => ipcRenderer.invoke('app-window:capture', maxWidth),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  writeClipboardText: (text: string) => ipcRenderer.invoke('clipboard:write-text', text),
  browserImportAvailable: () => ipcRenderer.invoke('browser-import:available'),
  importChromeCookies: () => ipcRenderer.invoke('browser-import:chrome'),
  browserHistorySuggest: (typed: string, limit?: number) =>
    ipcRenderer.invoke('browser-history:suggest', typed, limit),
  browserHistoryTop: (limit?: number) => ipcRenderer.invoke('browser-history:top', limit),
  clearBrowserHistory: () => ipcRenderer.invoke('browser-history:clear'),
  isBrowserStateSecure: () => ipcRenderer.invoke('browser-state:secure'),
  getBrowserState: (key: string) => ipcRenderer.invoke('browser-state:get', key),
  setBrowserState: (key: string, value: unknown) =>
    ipcRenderer.invoke('browser-state:set', key, value),
  setBrowserPageFrozen: (pageId: number, frozen: boolean) =>
    ipcRenderer.invoke('browser-page:set-frozen', pageId, frozen),
  getPowerState: () => ipcRenderer.invoke('power:state'),
  onPowerChange: (callback: (state: { onBattery: boolean }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state === 'object' && state !== null && 'onBattery' in state) {
        callback({ onBattery: state.onBattery === true });
      }
    };
    ipcRenderer.on('power:changed', listener);
    return () => ipcRenderer.removeListener('power:changed', listener);
  },
  onBrowserMemoryPressure: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('browser-pages:memory-pressure', listener);
    return () => ipcRenderer.removeListener('browser-pages:memory-pressure', listener);
  },
  preconnectBrowserPage: (url: string) => ipcRenderer.invoke('browser:preconnect', url),
  bringAppToFront: () => ipcRenderer.send('browser:bring-to-front'),
  // The View menu's zoom (⌘+, ⌘-, ⌘0), for the app to take: its browser's page if the
  // browser has the keyboard, else the app, through zoomApp.
  onAppZoomRequest: (callback: (step: 'in' | 'out' | 'reset') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, step: unknown) => {
      if (step === 'in' || step === 'out' || step === 'reset') callback(step);
    };
    ipcRenderer.on('app-zoom-request', listener);
    return () => ipcRenderer.removeListener('app-zoom-request', listener);
  },
  zoomApp: (step: 'in' | 'out' | 'reset') => ipcRenderer.send('app-zoom:apply', step),
  onBrowserPageZoom: (callback: (pageId: number, direction: 'in' | 'out') => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pageId: unknown, direction: unknown) => {
      if (typeof pageId === 'number' && (direction === 'in' || direction === 'out')) {
        callback(pageId, direction);
      }
    };
    ipcRenderer.on('browser-page-zoom', listener);
    return () => ipcRenderer.removeListener('browser-page-zoom', listener);
  },
  // The in-app browsers' downloads. Listening is what has the desktop app save them
  // and pass their progress on; without it, Electron handles them as before.
  onBrowserDownload: (callback: (download: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, download: unknown) => callback(download);
    ipcRenderer.on('browser-download', listener);
    ipcRenderer.send('browser-downloads:accept');
    return () => ipcRenderer.removeListener('browser-download', listener);
  },
  browserDownloadAction: (id: string, action: string) =>
    ipcRenderer.invoke('browser-download:act', id, action),
  // Browser keys pressed inside a page — back, forward, the address, the tab list,
  // moving between tabs — for the app to act on. Asking for them is what tells the
  // desktop app to take them from the page; with no one listening, pages keep them.
  onBrowserCommand: (callback: (command: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, command: unknown) => {
      if (typeof command === 'string') callback(command);
    };
    ipcRenderer.on('browser-command', listener);
    browserCommandListeners += 1;
    if (browserCommandListeners === 1) ipcRenderer.send('browser-commands:accept', true);
    return () => {
      ipcRenderer.removeListener('browser-command', listener);
      browserCommandListeners -= 1;
      if (browserCommandListeners === 0) ipcRenderer.send('browser-commands:accept', false);
    };
  },
  browserImportBrowsers: () => ipcRenderer.invoke('browser-import:browsers'),
  browserImportProfiles: (browser: string) => ipcRenderer.invoke('browser-import:profiles', browser),
  browserImport: (sourceId: string) => ipcRenderer.invoke('browser-import:run', sourceId),
  openBrowserAccessSettings: (access: 'app-data' | 'full-disk') =>
    ipcRenderer.invoke('browser-import:open-access-settings', access),

  // File Management APIs
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  exportCanvasMarkdown: (fileName: string, content: string) =>
    ipcRenderer.invoke('canvas:export-markdown', { fileName, content }),
  exportCanvasPdf: (fileName: string, html: string) =>
    ipcRenderer.invoke('canvas:export-pdf', { fileName, html }),

  // Spaces MCP: sign in and out (kept in the OS credential store), verify its key with the
  // emailed code, and its status. Main process only answers the main window; the session
  // never comes back here.
  getSpacesMcpStatus: () => ipcRenderer.invoke('spaces-mcp:status'),
  signInSpacesMcp: () => ipcRenderer.invoke('spaces-mcp:sign-in'),
  verifySpacesMcpKey: () => ipcRenderer.invoke('spaces-mcp:verify'),
  submitSpacesMcpCode: (code: string) => ipcRenderer.invoke('spaces-mcp:submit-code', code),
  resendSpacesMcpCode: () => ipcRenderer.invoke('spaces-mcp:resend-code'),
  signOutSpacesMcp: () => ipcRenderer.invoke('spaces-mcp:sign-out'),
  approveSpacesMcpClaw: () => ipcRenderer.invoke('spaces-mcp:approve-claw'),
  cancelSpacesMcpClaw: () => ipcRenderer.invoke('spaces-mcp:cancel-claw'),

  getErrorReportNativeLogs: () => ipcRenderer.invoke('error-report:get-native-logs'),
  getErrorReportScreenSources: () => ipcRenderer.invoke('error-report:get-screen-sources'),
  saveErrorReportFile: (fileName: string, buffer: ArrayBuffer | null, sourcePath: string | null) =>
    ipcRenderer.invoke('error-report:save-file', { fileName, buffer, sourcePath }),

  // Error Report Recorder APIs
  startErrorReportRecording: (sourceId: string, withMic: boolean) =>
    ipcRenderer.invoke('error-report:start-recording', { sourceId, withMic }),
  stopErrorReportRecording: () =>
    ipcRenderer.invoke('error-report:stop-recording'),
  getErrorReportRecordingState: () =>
    ipcRenderer.invoke('error-report:get-recording-state'),
  readErrorReportRecordingFile: (recordingToken: string) =>
    ipcRenderer.invoke('error-report:read-recording-file', { recordingToken }),
  cleanupErrorReportRecording: (filePath: string) =>
    ipcRenderer.invoke('error-report:cleanup-recording', { filePath }),
  onErrorReportRecordingProgress: (callback: (data: { elapsedSeconds: number }) => void) => {
    const listener = (_event: unknown, data: { elapsedSeconds: number }) => callback(data);
    ipcRenderer.on('error-report:recording-progress', listener);
    return () => ipcRenderer.removeListener('error-report:recording-progress', listener);
  },

  // Bundle version API
  getBundleVersion: () => ipcRenderer.invoke('get-bundle-version'),

  // App update APIs
  onAppUpdateAvailable: (callback: (data: { currentVersion: string; latestVersion: string }) => void) => {
    const listener = (_event: unknown, data: { currentVersion: string; latestVersion: string }) => callback(data);
    ipcRenderer.on('app-update-available', listener);
    return () => ipcRenderer.removeListener('app-update-available', listener);
  },
  applyAppUpdate: () => ipcRenderer.send('apply-app-update'),
  requestAllMediaPermissions: () =>
    ipcRenderer.invoke('request-all-media-permissions'),

  // Generic IPC send (used by standalone HTML windows like meeting-popup)
  ipcSend: (channel: string, ...args: unknown[]) => {
    const allowed = [
      'app:theme-changed',
      'call:state-changed',
      'meeting-popup:content-height',
      'agent-consent:content-height',
      'recording-pill:recording-stopped',
      'recording:renderer-ready',
      'recording:set-minimized',
      'recording:state-changed',
    ];
    if (allowed.includes(channel)) ipcRenderer.send(channel, ...args);
  },

  // Meeting Detector APIs
  meetingDetector: {
    onStartRecordingFromMeeting: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('meeting:start-recording', listener);
      return () => ipcRenderer.removeListener('meeting:start-recording', listener);
    },
    onStopRecordingFromMeeting: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('meeting:stop-recording', listener);
      return () => ipcRenderer.removeListener('meeting:stop-recording', listener);
    },
    setEnabled: (enabled: boolean) => {
      ipcRenderer.send('meeting-detection:set-enabled', enabled);
    },
    // One subscription over both edges, so a consumer that only cares whether a
    // meeting is running cannot end up handling one event and missing the other.
    onMeetingStateChanged: (
      callback: (meeting: { app: string; startedAt: string } | null) => void,
    ) => {
      const onDetected = (_event: unknown, meeting: { app: string; startedAt: string }) =>
        callback(meeting);
      const onEnded = () => callback(null);
      ipcRenderer.on('meeting:detected', onDetected);
      ipcRenderer.on('meeting:ended', onEnded);
      return () => {
        ipcRenderer.removeListener('meeting:detected', onDetected);
        ipcRenderer.removeListener('meeting:ended', onEnded);
      };
    },
    getCurrentMeeting: (): Promise<{ app: string; startedAt: string } | null> =>
      ipcRenderer.invoke('meeting:get-current'),
  },

  // Deliberately its own namespace rather than part of `meetingDetector`: this
  // is raw mic activity, and unlike everything above it the meeting-detection
  // preference has no say over it.
  micMonitor: {
    onStateChanged: (callback: (active: boolean) => void) => {
      const listener = (_event: unknown, data: { active: boolean }) => callback(data.active);
      ipcRenderer.on('mic:state-changed', listener);
      return () => ipcRenderer.removeListener('mic:state-changed', listener);
    },
    getState: (): Promise<boolean> => ipcRenderer.invoke('mic:get-state'),
  },

  // Meeting popup (used by the popup window itself)
  meetingPopup: {
    onShow: (callback: (data: { app: string; startedAt: string }) => void) => {
      const listener = (_event: unknown, data: { app: string; startedAt: string }) => callback(data);
      ipcRenderer.on('meeting-popup:show', listener);
      return () => ipcRenderer.removeListener('meeting-popup:show', listener);
    },
    onUpdate: (callback: (data: { app: string; startedAt: string }) => void) => {
      const listener = (_event: unknown, data: { app: string; startedAt: string }) => callback(data);
      ipcRenderer.on('meeting-popup:update', listener);
      return () => ipcRenderer.removeListener('meeting-popup:update', listener);
    },
    onHide: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('meeting-popup:hide', listener);
      return () => ipcRenderer.removeListener('meeting-popup:hide', listener);
    },
    dismiss: () => ipcRenderer.send('meeting-popup:dismiss'),
    startRecording: () => ipcRenderer.send('meeting-popup:start-recording'),
  },

  // Floating incoming-call card. Its presence tells the dashboard this build
  // will turn `window.open('', 'xyne-incoming-call:…')` into the floating card.
  incomingCallWindow: (() => {
    // The main process only listens for app focus while a page is subscribed.
    let focusSubscribers = 0;
    return {
      bringAppToFront: () => ipcRenderer.send('incoming-call-window:bring-app-to-front'),
      isAppFocused: (): Promise<boolean> => ipcRenderer.invoke('incoming-call-window:is-app-focused'),
      getHost: (): Promise<{ isMain: boolean; mainExists: boolean }> =>
        ipcRenderer.invoke('incoming-call-window:get-host'),
      onAppFocusChanged: (callback: (focused: boolean) => void) => {
        const listener = (_event: unknown, focused: boolean) => callback(focused);
        ipcRenderer.on('incoming-call-window:app-focus-changed', listener);
        if (focusSubscribers++ === 0) ipcRenderer.send('incoming-call-window:watch-focus', true);
        return () => {
          ipcRenderer.removeListener('incoming-call-window:app-focus-changed', listener);
          if (--focusSubscribers === 0) ipcRenderer.send('incoming-call-window:watch-focus', false);
        };
      },
    };
  })(),

  // Agent authorization consent modal (used by the consent window itself)
  agentConsent: {
    onShow: (
      callback: (data: {
        agentName: string;
        agentType: string;
        description: string;
        requestedBy: string;
        signed: boolean | null;
        isKnown: boolean;
        capabilities: string[];
      }) => void,
    ) => {
      const listener = (_event: unknown, data: any) => callback(data);
      ipcRenderer.on('agent-consent:show', listener);
      return () => ipcRenderer.removeListener('agent-consent:show', listener);
    },
    respond: (result: { approved: boolean; duration: 'none' | '5min' | '1hour' | 'session' }) =>
      ipcRenderer.send('agent-consent:respond', result),
  },

  // Screen Picker — in-app overlay instead of macOS native picker
  screenPicker: {
    onShow: (callback: (data: { sources: { id: string; name: string; thumbnail: string; displayId: string; type: 'screen' | 'window' }[]; permissionError: 'denied' | null }) => void) => {
      const listener = (_event: unknown, data: { sources: { id: string; name: string; thumbnail: string; displayId: string; type: 'screen' | 'window' }[]; permissionError: 'denied' | null }) => callback(data);
      ipcRenderer.on('screen-picker:show', listener);
      return () => ipcRenderer.removeListener('screen-picker:show', listener);
    },
    onClose: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('screen-picker:close', listener);
      return () => ipcRenderer.removeListener('screen-picker:close', listener);
    },
    select: (sourceId: string, shareAudio: boolean) => {
      ipcRenderer.send('screen-picker:select', sourceId, shareAudio);
    },
    cancel: () => {
      ipcRenderer.send('screen-picker:cancel');
    },
    setEnabled: (enabled: boolean) => {
      ipcRenderer.send('screen-picker:set-enabled', enabled);
    },
  },

  // Recording pill (persistent floating pill while recording is active)
  recordingPill: {
    onShow: (callback: (state: RecordingPillState) => void) => {
      const listener = (_event: unknown, state: RecordingPillState) => callback(state);
      ipcRenderer.on('recording-pill:show', listener);
      return () => ipcRenderer.removeListener('recording-pill:show', listener);
    },
    onHide: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('recording-pill:hide', listener);
      return () => ipcRenderer.removeListener('recording-pill:hide', listener);
    },
    onThemeChanged: (callback: (theme: 'light' | 'dark') => void) => {
      const listener = (_event: unknown, theme: 'light' | 'dark') => callback(theme);
      ipcRenderer.on('recording-pill:theme-changed', listener);
      return () => ipcRenderer.removeListener('recording-pill:theme-changed', listener);
    },
    onMinimizedChanged: (callback: (minimized: boolean) => void) => {
      const listener = (_event: unknown, minimized: boolean) => callback(minimized);
      ipcRenderer.on('recording:minimized-changed', listener);
      return () => ipcRenderer.removeListener('recording:minimized-changed', listener);
    },
    stopRecording: () => ipcRenderer.send('recording-pill:stop-recording'),
    resumeRecording: () => ipcRenderer.send('recording-pill:resume-recording'),
    openApp: () => ipcRenderer.send('recording-pill:open-app'),
    setIgnoreMouse: (ignore: boolean) => ipcRenderer.send('recording-pill:set-ignore-mouse', ignore),
    dragStart: () => ipcRenderer.send('recording-pill:drag-start'),
    dragEnd: () => ipcRenderer.send('recording-pill:drag-end'),
  },

  platform: process.platform,

  tray: {
    getVisible: () => ipcRenderer.invoke('tray:get-visible'),
    setVisible: (visible: boolean) => ipcRenderer.send('tray:set-visible', visible),
    onVisibleChanged: (callback: (visible: boolean) => void) => {
      const listener = (_event: unknown, visible: boolean) => callback(visible);
      ipcRenderer.on('tray:visible-changed', listener);
      return () => ipcRenderer.removeListener('tray:visible-changed', listener);
    },
  },

  recordingPillSettings: {
    getEnabled: () => ipcRenderer.invoke('recording-pill:get-enabled'),
    setEnabled: (enabled: boolean) => ipcRenderer.send('recording-pill:set-enabled', enabled),
    onEnabledChanged: (callback: (enabled: boolean) => void) => {
      const listener = (_event: unknown, enabled: boolean) => callback(enabled);
      ipcRenderer.on('recording-pill:enabled-changed', listener);
      return () => ipcRenderer.removeListener('recording-pill:enabled-changed', listener);
    },
  },

  // Calls hosted in their own window. The main window opens and commands it;
  // the call window takes the handoff and reports status back.
  callWindow: {
    open: (payload: {
      handoff: Record<string, unknown>;
      workspaceId: string | null;
      userId: string | null;
    }): Promise<number> => ipcRenderer.invoke('call-window:open', payload),
    getStatus: (): Promise<unknown> => ipcRenderer.invoke('call-window:get-status'),
    prepare: (payload: { workspaceId: string | null; userId: string | null }) =>
      ipcRenderer.send('call-window:prepare', payload),
    cancelPrepare: () => ipcRenderer.send('call-window:cancel-prepare'),
    sendCommand: (command: { type: string; endForAll?: boolean }) =>
      ipcRenderer.send('call-window:command', command),
    focus: () => ipcRenderer.send('call-window:focus'),
    onStatus: (callback: (status: unknown) => void) => {
      const listener = (_event: unknown, status: unknown) => callback(status);
      ipcRenderer.on('call-window:status', listener);
      return () => ipcRenderer.removeListener('call-window:status', listener);
    },
    takeHandoff: (): Promise<unknown> => ipcRenderer.invoke('call-window:take-handoff'),
    onPreparing: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('call-window:preparing', listener);
      return () => ipcRenderer.removeListener('call-window:preparing', listener);
    },
    onHandoffReady: (callback: () => void) => {
      const listener = () => callback();
      ipcRenderer.on('call-window:handoff-ready', listener);
      return () => ipcRenderer.removeListener('call-window:handoff-ready', listener);
    },
    reportStatus: (status: Record<string, unknown>) =>
      ipcRenderer.send('call-window:status', status),
    onCommand: (callback: (command: { type: string; endForAll?: boolean }) => void) => {
      const listener = (_event: unknown, command: { type: string; endForAll?: boolean }) =>
        callback(command);
      ipcRenderer.on('call-window:command', listener);
      return () => ipcRenderer.removeListener('call-window:command', listener);
    },
    openInMain: (appPath: string, workspaceId?: string) =>
      ipcRenderer.send('call-window:open-in-main', appPath, workspaceId),
  },

  clawOverlay: {
    setIgnoreMouse: (ignore: boolean) => ipcRenderer.send('claw:set-ignore-mouse', ignore),
    setExpanded: (expanded: boolean) => ipcRenderer.send('claw:set-expanded', expanded),
    focus: () => ipcRenderer.send('claw:focus'),
    blur: () => ipcRenderer.send('claw:blur'),
    onVisibility: (callback: (visible: boolean) => void) => {
      const listener = (_event: unknown, visible: boolean) => callback(visible);
      ipcRenderer.on('claw:visibility', listener);
      return () => ipcRenderer.removeListener('claw:visibility', listener);
    },
    openInMain: (pathname: string) => ipcRenderer.send('claw:open-in-main', pathname),
    setPanelHeight: (height: number) => ipcRenderer.send('claw:set-panel-height', height),
    reconcile: (rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    }): Promise<boolean | null> => ipcRenderer.invoke('claw:reconcile', rect),
    onPanelHeight: (callback: (height: number) => void) => {
      const listener = (_event: unknown, height: number) => callback(height);
      ipcRenderer.on('claw:panel-height', listener);
      return () => ipcRenderer.removeListener('claw:panel-height', listener);
    },

    getEnabled: (): Promise<boolean> => ipcRenderer.invoke('claw:get-enabled'),
    setEnabled: (enabled: boolean) => ipcRenderer.send('claw:set-enabled', enabled),
    onEnabledChanged: (callback: (enabled: boolean) => void) => {
      const listener = (_event: unknown, enabled: boolean) => callback(enabled);
      ipcRenderer.on('claw:enabled-changed', listener);
      return () => ipcRenderer.removeListener('claw:enabled-changed', listener);
    },
  },

  localHarness: {
    getStatus: () => ipcRenderer.invoke('local-harness:status'),
    detect: () => ipcRenderer.invoke('local-harness:detect'),
    connect: () => ipcRenderer.invoke('local-harness:connect'),
    disconnect: () => ipcRenderer.invoke('local-harness:disconnect'),
    connectComputer: () => ipcRenderer.invoke('local-harness:connect-computer'),
    disconnectComputer: () => ipcRenderer.invoke('local-harness:disconnect-computer'),
    setProviderEnabled: (provider: string, enabled: boolean) =>
      ipcRenderer.invoke('local-harness:set-provider', provider, enabled),
    pickFolder: (): Promise<{ path: string; name: string; branch?: string; remote?: string } | null> =>
      ipcRenderer.invoke('local-harness:pick-folder'),
    listFolders: (): Promise<Array<{ path: string; name: string }>> =>
      ipcRenderer.invoke('local-harness:list-folders'),
    onPageToolRequest: (
      callback: (req: { id: string; toolName: string; args: Record<string, unknown> }) => void,
    ) => {
      const listener = (
        _event: unknown,
        req: { id: string; toolName: string; args: Record<string, unknown> },
      ) => callback(req);
      ipcRenderer.on('local-harness:page-tool', listener);
      return () => ipcRenderer.removeListener('local-harness:page-tool', listener);
    },
    sendPageToolResult: (id: string, result: { ok: boolean; content: string; image?: { data: string; mimeType: string } }) => {
      ipcRenderer.send('local-harness:page-tool-result', { id, result });
    },
  },
};

if (isTrustedOrigin()) {
  contextBridge.exposeInMainWorld('electronAPI', electronAPI);
} else {
  // The privileged bridge is intentionally withheld for untrusted origins.
}
