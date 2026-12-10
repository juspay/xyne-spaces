import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import log from 'electron-log/main';
import { DEV_ORG } from '../app/config';
import { keychain } from '../keychain';
import { withDeviceCaName } from '../keychain/deviceCa';
import { isCallActive, isRecordingInProgress } from '../services/recording-controller';
import { getMainWindow } from '../window/manager';
import { activeOrg, type ActiveOrg } from './active-org';
import { isOrgId, orgServesHost, type OrgConfig, type OrgDirectory } from './org-config';
import {
  activateOrg,
  deactivateOrg,
  notifyOrgStarted,
  orgBrowserTabsSession,
  orgPanelSession,
  orgSession,
} from './org-context';
import {
  cachedDirectory,
  cachedOrgConfig,
  fetchDirectory,
  fetchOrgConfig,
  hasOrgDirectory,
  knownOrgConfigs,
  legacyChecked,
  legacyOrgId,
  markLegacyChecked,
  selectedOrgId,
  setLegacyOrgId,
  setSelectedOrgId,
} from './org-registry';
import { closeOrgPicker, getOrgPickerWindow, showOrgPicker } from './picker-window';

let openMainWindow: () => Promise<void> = async () => undefined;
let switching = false;

/** True while one organization's windows are closed to open another's: the app is not quitting. */
export function isSwitchingOrganization(): boolean {
  return switching;
}

const toActive = (config: OrgConfig): ActiveOrg => ({
  config,
  legacy: legacyOrgId() === config.id,
});

async function enter(org: ActiveOrg): Promise<void> {
  await activateOrg(org);
  await openMainWindow();
  await notifyOrgStarted();
}

function refreshInBackground(id: string): void {
  // What is fetched now is used from the next launch.
  void fetchOrgConfig(id).catch((error: unknown) => {
    log.warn(`[Org] Could not refresh the config for ${id}:`, error);
  });
  void fetchDirectory().catch((error: unknown) => {
    log.warn('[Org] Could not refresh the directory:', error);
  });
}

/**
 * An install from before organizations could be chosen holds a device certificate from its
 * organization's CA. That organization is taken up as it was, in the app's original storage.
 */
async function detectLegacyOrg(): Promise<ActiveOrg | null> {
  if (legacyChecked()) return null;
  let directory: OrgDirectory;
  try {
    directory = await fetchDirectory();
  } catch (error) {
    log.warn('[Org] Could not load the directory to look for an existing identity:', error);
    return null;
  }
  for (const entry of directory.orgs) {
    const caName = entry.deviceCaCommonName;
    if (!caName) continue;
    if (!(await withDeviceCaName(caName, () => keychain.checkIdentity()))) continue;
    try {
      const config = await fetchOrgConfig(entry.id);
      setLegacyOrgId(config.id);
      setSelectedOrgId(config.id);
      markLegacyChecked();
      log.info(`[Org] Found an existing identity for ${config.id}`);
      return { config, legacy: true };
    } catch (error) {
      log.warn(`[Org] Could not load the config for ${entry.id}:`, error);
      return null;
    }
  }
  markLegacyChecked();
  return null;
}

async function resolveStartupOrg(): Promise<ActiveOrg | null> {
  if (DEV_ORG) return { config: DEV_ORG, legacy: true };
  if (!hasOrgDirectory()) return null;

  const selected = selectedOrgId();
  if (selected) {
    const cached = cachedOrgConfig(selected);
    if (cached) {
      refreshInBackground(selected);
      return toActive(cached);
    }
    try {
      return toActive(await fetchOrgConfig(selected));
    } catch (error) {
      log.warn(`[Org] No usable config for ${selected}:`, error);
      return null;
    }
  }
  return detectLegacyOrg();
}

/** Opens the organization in use, or the picker when none has been chosen. */
export async function startOrganization(): Promise<void> {
  const org = await resolveStartupOrg();
  if (org) {
    await enter(org);
  } else {
    showOrgPicker();
  }
}

/** Shows the organization's main window, or the picker when no organization is in use. */
export async function openOrganizationWindow(): Promise<void> {
  if (!activeOrg()) {
    showOrgPicker();
    return;
  }
  const existing = getMainWindow();
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }
  await openMainWindow();
}

// The windows that show the organization: those on its sessions, other than the app's own
// local pages (which share the default session with the legacy org).
function closeOrgWindows(): void {
  const sessions = new Set([orgSession(), orgPanelSession(), orgBrowserTabsSession()]);
  const picker = getOrgPickerWindow();
  const main = getMainWindow();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win === picker || win.isDestroyed()) continue;
    if (!sessions.has(win.webContents.session)) continue;
    const isLocalPage = win.webContents.getURL().startsWith('file:');
    if (win === main || !isLocalPage) win.destroy();
  }
}

async function showBusyMessage(): Promise<void> {
  const recording = isRecordingInProgress();
  const call = isCallActive();
  const subject = recording && call ? 'call and recording' : recording ? 'recording' : 'call';
  const options: Electron.MessageBoxOptions = {
    type: 'info',
    buttons: ['OK'],
    title: 'Cannot switch organization',
    message: `Finish your ${subject} before switching organization.`,
    detail: 'Switching closes the current organization, which would end it.',
  };
  const parent = getOrgPickerWindow() ?? getMainWindow();
  await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
}

/**
 * Leaves the organization in use and opens another. Returns false when it could not: a call or
 * a recording is running, or the other organization's config is not available.
 */
export async function switchOrganization(id: string): Promise<boolean> {
  if (switching) return false;
  if (activeOrg()?.config.id === id) {
    await openOrganizationWindow();
    return true;
  }
  if (activeOrg() && (isCallActive() || isRecordingInProgress())) {
    await showBusyMessage();
    return false;
  }

  let config = cachedOrgConfig(id);
  if (config) {
    refreshInBackground(id);
  } else {
    config = await fetchOrgConfig(id);
  }

  switching = true;
  try {
    if (activeOrg()) {
      closeOrgWindows();
      await deactivateOrg();
    }
    setSelectedOrgId(id);
    await enter(toActive(config));
  } finally {
    switching = false;
  }
  return true;
}

/** The organization this install knows whose pages are served from the hostname, if any. */
export function orgForHost(hostname: string): OrgConfig | null {
  const current = activeOrg()?.config;
  if (current && orgServesHost(current, hostname)) return current;
  return knownOrgConfigs().find((org) => orgServesHost(org, hostname)) ?? null;
}

interface PickerList {
  orgs: { id: string; name: string; current: boolean }[];
  error?: string;
}

async function listForPicker(): Promise<PickerList> {
  if (!hasOrgDirectory()) {
    return { orgs: [], error: 'This build is not set up with a list of organizations.' };
  }
  let directory: OrgDirectory | null;
  let error: string | undefined;
  try {
    directory = await fetchDirectory();
  } catch (fetchError) {
    log.warn('[Org] Could not load the directory:', fetchError);
    directory = cachedDirectory();
    if (!directory) error = 'Could not load the list of organizations. Check your connection.';
  }
  const currentId = activeOrg()?.config.id;
  return {
    orgs: (directory?.orgs ?? [])
      .map((org) => ({ id: org.id, name: org.name, current: org.id === currentId }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    ...(error ? { error } : {}),
  };
}

function isPickerSender(event: IpcMainInvokeEvent): boolean {
  const picker = getOrgPickerWindow();
  return !!picker && event.sender === picker.webContents && event.senderFrame === event.sender.mainFrame;
}

/**
 * Sets up choosing and switching organizations. `open` creates the main window of the
 * organization in use.
 */
export function setupOrganizations(open: () => Promise<void>): void {
  openMainWindow = open;

  ipcMain.handle('org-picker:list', async (event): Promise<PickerList> => {
    if (!isPickerSender(event)) throw new Error('Unauthorized sender');
    // The directory may not have been reachable at launch, when an existing identity is looked for.
    if (!activeOrg() && hasOrgDirectory()) {
      const existing = await detectLegacyOrg();
      if (existing) {
        await enter(existing);
        closeOrgPicker();
        return { orgs: [] };
      }
    }
    return listForPicker();
  });

  ipcMain.handle('org-picker:select', async (event, id: unknown): Promise<{ error?: string }> => {
    if (!isPickerSender(event)) throw new Error('Unauthorized sender');
    if (!isOrgId(id)) return { error: 'Unknown organization.' };
    try {
      if (await switchOrganization(id)) closeOrgPicker();
      return {};
    } catch (error) {
      log.error(`[Org] Could not open ${id}:`, error);
      return { error: 'Could not open this organization. Check your connection and try again.' };
    }
  });
}
