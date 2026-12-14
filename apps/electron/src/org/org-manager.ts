import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { X509Certificate } from 'crypto';
import { existsSync } from 'fs';
import log from 'electron-log/main';
import { DEV_ORG } from '../app/config';
import { keychain } from '../keychain';
import { commonNameOf, withDeviceCaName } from '../keychain/deviceCa';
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
  scopedOrgDataDir,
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
/** Settles when the change of organization under way, if any, is over. */
let changing: Promise<void> | null = null;

let startupDone: () => void = () => undefined;
const startup = new Promise<void>((resolve) => {
  startupDone = resolve;
});

/** True while one organization's windows are closed to open another's: the app is not quitting. */
export function isSwitchingOrganization(): boolean {
  return switching;
}

/** Runs one change of organization at a time; null when another is already under way. */
async function exclusively<T>(run: () => Promise<T>): Promise<T | null> {
  if (changing) return null;
  let done: () => void = () => undefined;
  changing = new Promise<void>((resolve) => {
    done = resolve;
  });
  try {
    return await run();
  } finally {
    changing = null;
    done();
  }
}

/**
 * Resolves once launch has opened an organization or the picker, and no change of organization
 * is under way.
 */
export async function organizationSettled(): Promise<void> {
  await startup;
  while (changing) await changing;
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
  try {
    const org = await resolveStartupOrg();
    if (org) {
      await enter(org);
    } else {
      showOrgPicker();
    }
  } finally {
    startupDone();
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
 * An existing install is not always recognised at launch: the directory or the config may have
 * been unreachable, or the directory entry may name no CA. The first time an organization is
 * opened, its own CA is looked for in the keychain, so the install still keeps the app's original
 * storage. Runs while no organization is in use, as the lookup stands in for the device CA.
 */
async function claimLegacyStorage(config: OrgConfig): Promise<void> {
  if (legacyOrgId() || existsSync(scopedOrgDataDir(config.id))) return;
  try {
    const caName = commonNameOf(new X509Certificate(config.deviceCaPem).subject);
    if (!caName || !(await withDeviceCaName(caName, () => keychain.checkIdentity()))) return;
  } catch (error) {
    log.warn(`[Org] Could not look for an existing identity for ${config.id}:`, error);
    return;
  }
  setLegacyOrgId(config.id);
  markLegacyChecked();
  log.info(`[Org] Found an existing identity for ${config.id}`);
}

/**
 * Leaves the organization in use and opens another. Returns false when it could not: a call or
 * a recording is running, another change of organization is under way, or the other
 * organization's config is not available.
 */
export async function switchOrganization(id: string): Promise<boolean> {
  return (await exclusively(() => performSwitch(id))) ?? false;
}

async function performSwitch(id: string): Promise<boolean> {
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
    await claimLegacyStorage(config);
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
      const entered = await exclusively(async () => {
        if (activeOrg()) return false;
        const existing = await detectLegacyOrg();
        if (!existing) return false;
        await enter(existing);
        return true;
      });
      if (entered) {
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
