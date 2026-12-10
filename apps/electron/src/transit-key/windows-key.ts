import { createHash } from 'crypto';
import { config } from '../app/config';
import { activeOrg } from '../org/active-org';
import { availableField, base64Field, runHelper } from './helper-process';

/**
 * Talks to the bundled C helper (native/transit-key/windows-key.c → transit-key.exe) that keeps
 * transit keys in Windows CNG: the TPM, or on a PC without one the software key storage
 * provider. Windows keeps each key by name per Windows user.
 */

const HELPER = 'transit-key.exe';

/**
 * Keys are named per app flavor (XyneTransitKey, XyneTransitKey-dev) and per organization
 * (a 10-character tag; none for the legacy org), as on macOS where each keeps its own Enclave
 * handles in its own data directory.
 */
function keyNamePrefix(): string {
  const org = activeOrg();
  const tag =
    org && !org.legacy
      ? `-o${createHash('sha256').update(org.config.id).digest('hex').slice(0, 8)}`
      : '';
  return `XyneTransitKey${config.USER_DATA_SUFFIX}${tag}`;
}

// Legacy (desktop build without scoped transit keys): remove once those builds are unsupported.
export function deviceKeyName(): string {
  return keyNamePrefix();
}

/**
 * A scope's key: the prefix and the scope's 32-hex-digit id, at most 61 characters, within the
 * helper's 64 and its letters, digits and '-'.
 */
export function scopedKeyName(scopeId: string): string {
  return `${keyNamePrefix()}-${scopeId}`;
}

export type WindowsKeyProvider = 'tpm' | 'software';

/** Whether this PC has a TPM that does P-256 key agreement; without one, the software provider. */
export async function hasTpm(): Promise<boolean> {
  return availableField(await runHelper(HELPER, ['probe', 'tpm'], ''));
}

/** ECDH with the provider's key (created on first use) and a server's uncompressed P-256 point. */
export async function windowsAgree(
  provider: WindowsKeyProvider,
  keyName: string,
  serverPoint: Uint8Array
): Promise<{ secret: Buffer; publicKey: Buffer }> {
  const output = await runHelper(
    HELPER,
    ['agree', provider, keyName],
    Buffer.from(serverPoint).toString('base64')
  );
  return { secret: base64Field(output, 'secret'), publicKey: base64Field(output, 'publicKey') };
}

/** Removes the provider's key if it has one, so the next agree creates a fresh one. */
export async function deleteWindowsKey(
  provider: WindowsKeyProvider,
  keyName: string
): Promise<void> {
  await runHelper(HELPER, ['delete', provider, keyName], '');
}
