import { app, session } from 'electron';
import { mkdirSync } from 'fs';
import path from 'path';
import Store from 'electron-store';
import log from 'electron-log/main';
import { activeOrg, setActiveOrg, type ActiveOrg } from './active-org';

/**
 * Everything one organization keeps on this machine is its own: its sessions (cookies, storage,
 * cache), its data files and its stores. The legacy org keeps the locations the app used before
 * organizations could be chosen, so an existing install loses nothing.
 */

const scoped = (): ActiveOrg | null => {
  const org = activeOrg();
  return org && !org.legacy ? org : null;
};

/** The session the organization's own windows run in. */
export function orgSession(): Electron.Session {
  const org = scoped();
  return org ? session.fromPartition(`persist:org-${org.config.id}`) : session.defaultSession;
}

/** The organization's own name for one of the app's named partitions, e.g. `persist:browser-tabs`. */
export function orgPartition(partition: string): string {
  const org = scoped();
  if (!org) return partition;
  const name = partition.replace(/^persist:/, '');
  return `persist:org-${org.config.id}:${name}`;
}

export const XYNE_SPACES_PARTITION = 'persist:xyne-spaces';
export const BROWSER_TABS_PARTITION = 'persist:browser-tabs';

/** Session of the browser panel's tabs that show the organization's own pages. */
export function orgPanelSession(): Electron.Session {
  return session.fromPartition(orgPartition(XYNE_SPACES_PARTITION));
}

/** Session of the in-app browser's tabs for other sites. */
export function orgBrowserTabsSession(): Electron.Session {
  return session.fromPartition(orgPartition(BROWSER_TABS_PARTITION));
}

/** The data directory of an organization that does not use the legacy locations. */
export function scopedOrgDataDir(id: string): string {
  return path.join(app.getPath('userData'), 'orgs', id);
}

/** A path in the organization's data directory. */
export function orgDataPath(...segments: string[]): string {
  const org = scoped();
  const root = org ? scopedOrgDataDir(org.config.id) : app.getPath('userData');
  return path.join(root, ...segments);
}

const stores = new Map<string, Store<Record<string, unknown>>>();

/** The organization's own electron-store of that name (the default store when none is given). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function orgStore<T extends Record<string, any> = Record<string, unknown>>(
  name?: string,
): Store<T> {
  const cwd = orgDataPath();
  const key = `${cwd}\n${name ?? ''}`;
  let store = stores.get(key);
  if (!store) {
    store = new Store<Record<string, unknown>>({ cwd, ...(name ? { name } : {}) });
    stores.set(key, store);
  }
  return store as unknown as Store<T>;
}

type Hook = () => void | Promise<void>;

const activatedHooks: Hook[] = [];
const startedHooks: Hook[] = [];
const deactivatingHooks: Hook[] = [];

/** Runs each time an organization becomes the one in use, after its sessions and paths resolve. */
export function onOrgActivated(hook: Hook): void {
  activatedHooks.push(hook);
}

/** Runs each time an organization's main window has been opened. */
export function onOrgStarted(hook: Hook): void {
  startedHooks.push(hook);
}

/** Runs before the organization in use is left, while its sessions and paths still resolve. */
export function onOrgDeactivating(hook: Hook): void {
  deactivatingHooks.push(hook);
}

async function runHooks(hooks: readonly Hook[], phase: string): Promise<void> {
  for (const hook of hooks) {
    try {
      await hook();
    } catch (error) {
      log.error(`[Org] ${phase} hook failed:`, error);
    }
  }
}

export async function activateOrg(org: ActiveOrg): Promise<void> {
  setActiveOrg(org);
  mkdirSync(orgDataPath(), { recursive: true, mode: 0o700 });
  log.info(`[Org] Using organization ${org.config.id}${org.legacy ? ' (legacy storage)' : ''}`);
  await runHooks(activatedHooks, 'Activation');
}

export async function notifyOrgStarted(): Promise<void> {
  await runHooks(startedHooks, 'Start');
}

export async function deactivateOrg(): Promise<void> {
  if (!activeOrg()) return;
  await runHooks(deactivatingHooks, 'Deactivation');
  setActiveOrg(null);
}
