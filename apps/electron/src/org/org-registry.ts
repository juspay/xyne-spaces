import { net } from 'electron';
import type { KeyObject } from 'crypto';
import Store from 'electron-store';
import log from 'electron-log/main';
import { ORG_CONFIG_PUBLIC_KEYS, ORG_DIRECTORY_URL } from '../app/config';
import {
  isOrgId,
  parseOrgConfig,
  parseOrgDirectory,
  parsePublicKeys,
  verifyEnvelope,
  type OrgConfig,
  type OrgDirectory,
  type SignedEnvelope,
} from './org-config';

/**
 * The organizations this install knows: the published directory, each chosen org's config, and
 * which one is in use. Documents are kept as published and verified again on every read, so
 * nothing on disk is trusted beyond its signature.
 */
interface Persisted {
  selectedOrgId?: string;
  /** The org whose data sits in the app's original, unscoped locations. */
  legacyOrgId?: string;
  /** Set once this install has been checked for an identity from before orgs could be chosen. */
  legacyChecked?: boolean;
  directory?: SignedEnvelope;
  configs?: Record<string, SignedEnvelope>;
}

const FETCH_TIMEOUT_MS = 10000;

let persisted: Store<Persisted> | null = null;
const store = (): Store<Persisted> => (persisted ??= new Store<Persisted>({ name: 'organizations' }));

let keys: Map<string, KeyObject> | null = null;
function publicKeys(): Map<string, KeyObject> {
  if (!keys) {
    try {
      keys = parsePublicKeys(ORG_CONFIG_PUBLIC_KEYS);
    } catch (error) {
      log.error('[Org] Could not read the verification keys:', error);
      keys = new Map();
    }
  }
  return keys;
}

/** Whether this build can look organizations up at all. */
export function hasOrgDirectory(): boolean {
  return ORG_DIRECTORY_URL !== '' && publicKeys().size > 0;
}

export function selectedOrgId(): string | null {
  return store().get('selectedOrgId') ?? null;
}

export function setSelectedOrgId(id: string): void {
  store().set('selectedOrgId', id);
}

export function legacyOrgId(): string | null {
  return store().get('legacyOrgId') ?? null;
}

export function setLegacyOrgId(id: string): void {
  store().set('legacyOrgId', id);
}

export function legacyChecked(): boolean {
  return store().get('legacyChecked') === true;
}

export function markLegacyChecked(): void {
  store().set('legacyChecked', true);
}

function readDirectory(envelope: unknown): OrgDirectory {
  return parseOrgDirectory(verifyEnvelope(envelope, publicKeys()));
}

function readConfig(envelope: unknown, id: string): OrgConfig {
  return parseOrgConfig(verifyEnvelope(envelope, publicKeys()), id);
}

export function cachedDirectory(): OrgDirectory | null {
  const envelope = store().get('directory');
  if (!envelope) return null;
  try {
    return readDirectory(envelope);
  } catch (error) {
    log.warn('[Org] Stored directory is not usable:', error);
    return null;
  }
}

export function cachedOrgConfig(id: string): OrgConfig | null {
  const envelope = store().get('configs')?.[id];
  if (!envelope) return null;
  try {
    return readConfig(envelope, id);
  } catch (error) {
    log.warn(`[Org] Stored config for ${id} is not usable:`, error);
    return null;
  }
}

/** Every org whose config this install holds. */
export function knownOrgConfigs(): OrgConfig[] {
  return Object.keys(store().get('configs') ?? {})
    .map((id) => cachedOrgConfig(id))
    .filter((org): org is OrgConfig => org !== null);
}

async function fetchEnvelope(resource: string): Promise<unknown> {
  const response = await net.fetch(`${ORG_DIRECTORY_URL}/${resource}`, {
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${resource}: HTTP ${response.status}`);
  return response.json();
}

/** The published directory. An older one than the stored copy is refused. */
export async function fetchDirectory(): Promise<OrgDirectory> {
  const envelope = await fetchEnvelope('directory.json');
  const directory = readDirectory(envelope);
  const current = cachedDirectory();
  if (current && directory.version < current.version) {
    throw new Error(`Directory version ${directory.version} is older than ${current.version}`);
  }
  store().set('directory', envelope as SignedEnvelope);
  return directory;
}

/** An org's published config. An older one than the stored copy is refused. */
export async function fetchOrgConfig(id: string): Promise<OrgConfig> {
  if (!isOrgId(id)) throw new Error('Invalid organization id');
  const envelope = await fetchEnvelope(`orgs/${id}.json`);
  const config = readConfig(envelope, id);
  const current = cachedOrgConfig(id);
  if (current && config.version < current.version) {
    throw new Error(`Config version ${config.version} for ${id} is older than ${current.version}`);
  }
  store().set('configs', { ...(store().get('configs') ?? {}), [id]: envelope as SignedEnvelope });
  return config;
}
