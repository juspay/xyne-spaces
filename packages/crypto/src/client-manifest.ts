import type { ClientEncryptionManifest } from './manifest.js';
import type { TransitKeyring } from './keyring.js';

export type {
  ClientManifestTransform,
  ClientManifestFieldRule,
  ClientManifestRule,
  ClientEncryptionManifest,
} from './manifest.js';

/** Error code the server answers a mutation with when its manifest is newer than the client's. */
export const CLIENT_MANIFEST_STALE_CODE = 'ENC_MANIFEST_STALE';

// No manifest exists without client encryption: every read is empty, every load a no-op.

export function setClientManifestKeyring(_next: TransitKeyring | null): void {}

export function getClientManifest(): ClientEncryptionManifest | null {
  return null;
}

export function getClientManifestRaw(): string | null {
  return null;
}

export async function refreshClientManifest(): Promise<ClientEncryptionManifest | null> {
  return null;
}

export async function refetchClientManifest(_version?: number): Promise<boolean> {
  return false;
}

export async function restoreClientManifest(_raw: string): Promise<ClientEncryptionManifest | null> {
  return null;
}

export function clearClientManifest(): void {}
