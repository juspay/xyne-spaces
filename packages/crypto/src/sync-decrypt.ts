import type { StoredPaths } from '@xyne/spec';
import type { TransitKeyring } from './keyring.js';
import type { EncryptedTableConfig } from './transit.js';

export type SyncKeyring = TransitKeyring | null | 'disabled';
type KeyringSource = () => SyncKeyring;
type EncryptedFields = Readonly<Record<string, EncryptedTableConfig>>;
type EncryptedFieldsSource = () => EncryptedFields;

// Sync traffic is plaintext in this build: sockets pass through and nothing is installed.

const NO_PATHS: StoredPaths = new Map();

export function nestedPathsOf(_encryptedFields: EncryptedFields, _table: string | undefined): StoredPaths {
  return NO_PATHS;
}

export function mapUnreadable(
  _paths: StoredPaths,
  _column: string,
  value: unknown,
  _open: (ciphertext: string) => string | undefined,
): unknown {
  return value;
}

export async function decryptPokeMessage(
  message: unknown,
  _keyring: TransitKeyring,
  _encryptedFields: EncryptedFields = {},
): Promise<unknown | null> {
  return message;
}

export function createDecryptingWebSocket(
  Base: typeof WebSocket,
  _getKeyring: KeyringSource,
  _getEncryptedFields: EncryptedFieldsSource = () => ({}),
): typeof WebSocket {
  return Base;
}

export function createEncryptingWebSocket(Base: typeof WebSocket, _getKeyring: KeyringSource): typeof WebSocket {
  return Base;
}

export function isSyncEncryptionInstalled(): boolean {
  return false;
}

export function installSyncDecryption(
  _getKeyring: KeyringSource,
  _getMutationKeyring?: KeyringSource,
  _getEncryptedFields?: EncryptedFieldsSource,
): void {}
