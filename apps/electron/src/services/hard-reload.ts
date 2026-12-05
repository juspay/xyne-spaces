import log from 'electron-log/main';
import { getMainWindow } from '../window/manager';

/**
 * Hard reload of the main window: clears the network cache (where bundles and
 * assets are cached), then reloads ignoring any remaining cache.
 */
export async function performHardReload(): Promise<void> {
  const mainWindow = getMainWindow();
  if (!mainWindow) {
    log.warn('[HardReload] Cannot reload - main window not available');
    return;
  }

  log.info('[HardReload] Performing hard reload of main window (clearing cache)...');

  try {
    await mainWindow.webContents.session.clearCache();
    log.info('[HardReload] Network cache cleared');
    mainWindow.webContents.reloadIgnoringCache();
    log.info('[HardReload] Hard reload initiated');
  } catch (error) {
    log.error('[HardReload] Error during hard reload:', error);
    mainWindow.webContents.reloadIgnoringCache();
  }
}
