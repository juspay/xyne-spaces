import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import log from 'electron-log/main';
import { isFirstPartyUrl } from '../services/request-interceptor';
import {
  clearScopedTransitKeys,
  deriveScopedTransitSharedSecret,
  deriveTransitSharedSecret,
  getScopedTransitPublicKey,
  getTransitPublicKey,
  isP256Point,
  isTransitKeyScope,
} from '../transit-key';

// Any app window's top-level first-party page — the main window, the call window, pop-outs —
// gets the same key for a workspace: each registers its public key on the shared session, so a
// window with a different key would overwrite the others'. Webviews and sub-frames are refused.
// That does not keep the browser panel's Xyne pages off the session: they have no transitKey
// API, so they register their own IndexedDB key on the session its synced cookies share.
function isAppPageSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  const trusted =
    !!frame &&
    frame.parent === null &&
    !!BrowserWindow.fromWebContents(event.sender) &&
    isFirstPartyUrl(frame.url);
  if (!trusted) {
    log.warn('[TransitKey] Blocked IPC from untrusted sender');
  }
  return trusted;
}

function checkScope(scope: unknown): string {
  if (!isTransitKeyScope(scope)) throw new Error('scope must be a workspace id');
  return scope;
}

function checkServerPoint(serverPoint: unknown): Uint8Array {
  if (!isP256Point(serverPoint)) {
    throw new Error('serverPoint must be a 65-byte uncompressed P-256 point');
  }
  return serverPoint;
}

export function setupTransitKeyIpcHandlers(): void {
  ipcMain.handle('transit-key:get-scoped-public-key', async (event, scope: unknown) => {
    if (!isAppPageSender(event)) throw new Error('Untrusted sender');
    return getScopedTransitPublicKey(checkScope(scope));
  });

  ipcMain.handle(
    'transit-key:derive-scoped',
    async (event, scope: unknown, serverPoint: unknown) => {
      if (!isAppPageSender(event)) throw new Error('Untrusted sender');
      return deriveScopedTransitSharedSecret(checkScope(scope), checkServerPoint(serverPoint));
    }
  );

  ipcMain.handle('transit-key:clear-scoped', async (event) => {
    if (!isAppPageSender(event)) throw new Error('Untrusted sender');
    return clearScopedTransitKeys();
  });

  // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
  ipcMain.handle('transit-key:get-public-key', async (event) => {
    if (!isAppPageSender(event)) throw new Error('Untrusted sender');
    return getTransitPublicKey();
  });

  // Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
  ipcMain.handle('transit-key:derive', async (event, serverPoint: unknown) => {
    if (!isAppPageSender(event)) throw new Error('Untrusted sender');
    return deriveTransitSharedSecret(checkServerPoint(serverPoint));
  });
}
