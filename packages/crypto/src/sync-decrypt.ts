import type { TransitKeyring } from './keyring.js';

export type SyncKeyring = TransitKeyring | null | 'disabled';
type KeyringSource = () => SyncKeyring;

// Sync traffic is plaintext in this build: sockets pass through and nothing is installed.

export async function decryptPokeMessage(message: unknown, _keyring: TransitKeyring): Promise<unknown | null> {
  return message;
}

export function createDecryptingWebSocket(Base: typeof WebSocket, _getKeyring: KeyringSource): typeof WebSocket {
  return Base;
}

export function createEncryptingWebSocket(Base: typeof WebSocket, _getKeyring: KeyringSource): typeof WebSocket {
  return Base;
}

export function isSyncEncryptionInstalled(): boolean {
  return false;
}

export function installSyncDecryption(_getKeyring: KeyringSource, _getMutationKeyring?: KeyringSource): void {}
