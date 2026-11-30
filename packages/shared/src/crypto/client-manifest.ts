import { getTransitPlatform } from './transit-platform.js';
import { TransitHttpError } from './transit.js';
import type { ClientEncryptionManifest } from '../enc-contracts/manifest.js';
import { decryptField, isEncryptedField } from './field-decrypt.js';
import type { TransitKeyring } from './keyring.js';

// The manifest types are defined once, next to the contracts they are generated from.
export type {
  ClientManifestTransform,
  ClientManifestFieldRule,
  ClientManifestRule,
  ClientEncryptionManifest,
} from '../enc-contracts/manifest.js';

export const CLIENT_MANIFEST_STALE_CODE = 'ENC_MANIFEST_STALE';

// Module-level store: the manifest is independent of the transit keyring, so it
// is kept here rather than in EncryptionConfig or key storage.
let currentManifest: ClientEncryptionManifest | null = null;
/** The manifest as the server sent it (still encrypted for the transit key), for a host to keep. */
let currentRaw: string | null = null;
let inFlight: Promise<ClientEncryptionManifest | null> | null = null;
/** Decrypts the manifest, which the backend sends encrypted with the transit key. */
let keyring: TransitKeyring | null = null;

/** The keyring the manifest response is decrypted with; set at bootstrap. */
export function setClientManifestKeyring(next: TransitKeyring | null): void {
  keyring = next;
}

export function getClientManifest(): ClientEncryptionManifest | null {
  return currentManifest;
}

/** The current manifest as received, so a host can keep it for an offline start. */
export function getClientManifestRaw(): string | null {
  return currentRaw;
}

function isManifest(value: unknown): value is ClientEncryptionManifest {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.version === 'number' &&
    typeof m.tag === 'string' &&
    Array.isArray(m.rules)
  );
}

/** `clientManifest` arrives as a JSON string, transit-encrypted when encryption is on. */
async function parseManifest(raw: unknown): Promise<ClientEncryptionManifest | null> {
  if (typeof raw !== 'string') return null;
  let json = raw;
  if (isEncryptedField(raw)) {
    if (!keyring) throw new Error('Client manifest is encrypted but no transit keyring is set');
    json = await decryptField(raw, keyring);
  }
  const manifest: unknown = JSON.parse(json);
  if (!isManifest(manifest)) throw new Error('Client manifest response is malformed');
  return manifest;
}

export function refreshClientManifest(): Promise<ClientEncryptionManifest | null> {
  if (inFlight) return inFlight;

  inFlight = (async () => {
    // Encrypted for the transit key registered for this session, which the server looks up.
    const response = await getTransitPlatform().http.request('/encryption-manifest');

    if (response.status === 404) {
      currentManifest = null;
      currentRaw = null;
      return null;
    }

    if (!response.ok) {
      throw new TransitHttpError(
        `Client encryption manifest request failed with status ${response.status}`,
        response.status,
      );
    }

    const data = (await response.json()) as { clientManifest?: unknown };
    const raw = data.clientManifest;
    currentManifest = await parseManifest(raw);
    currentRaw = typeof raw === 'string' ? raw : null;
    return currentManifest;
  })().finally(() => {
    inFlight = null;
  });

  return inFlight;
}

/** Waits between manifest refetches after a 409, about 11.5 s in all. */
const MANIFEST_REFETCH_DELAYS_MS = [0, 500, 1000, 2000, 4000, 4000];

/**
 * Refetches until the manifest is the version the server asked for (any freshly fetched
 * manifest when none is given). Shared by the REST retry and the Zero
 * mutation retry after ENC_MANIFEST_STALE.
 */
export async function refetchClientManifest(version?: number): Promise<boolean> {
  for (const delay of MANIFEST_REFETCH_DELAYS_MS) {
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    const manifest = await refreshClientManifest().catch(() => undefined);
    // 404: retrying will not change it.
    if (manifest === null) return false;
    if (manifest && (version === undefined || manifest.version === version)) return true;
  }
  return false;
}

/**
 * Restores a manifest kept from an earlier session (getClientManifestRaw), decrypted with the
 * keyring already set; throws when it is not for that keyring or is malformed.
 */
export async function restoreClientManifest(raw: string): Promise<ClientEncryptionManifest | null> {
  currentManifest = await parseManifest(raw);
  currentRaw = raw;
  return currentManifest;
}

export function clearClientManifest(): void {
  currentManifest = null;
  currentRaw = null;
  keyring = null;
}
