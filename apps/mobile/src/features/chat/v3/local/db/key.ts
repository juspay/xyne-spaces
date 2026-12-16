import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export type KeyDeps = {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  random(): Uint8Array;
  fileExists(): boolean;
};

export const ownerIdOf = (userId: string, workspaceId: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([userId, workspaceId]))));

/** The file exists but its key is gone (app reinstalled, keychain reset): the file cannot be read again. */
export class LostKeyError extends Error {}

const cache = new Map<string, string>();

/** 64-hex device key. Never regenerated while a database file exists. */
export async function chatDbKey(ownerId: string, deps: KeyDeps): Promise<string> {
  const cached = cache.get(ownerId);
  if (cached) return cached;
  const name = `chat-local-key-${ownerId}`;
  let key = await deps.get(name);
  if (!key) {
    if (deps.fileExists()) throw new LostKeyError('Chat database exists but its key is missing');
    key = bytesToHex(deps.random());
    await deps.set(name, key);
    if ((await deps.get(name)) !== key) throw new Error('Chat database key was not stored');
  }
  cache.set(ownerId, key);
  return key;
}

export const clearChatDbKeyCache = (): void => cache.clear();
