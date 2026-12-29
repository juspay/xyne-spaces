import type { TransitKeyring } from './keyring.js';

/** Ciphertext → plaintext, filled by prefetch. Nothing is decrypted in this build, so prefetch adds nothing. */
class DecryptionCache {
  private cache = new Map<string, string>();
  private subscribers = new Set<() => void>();

  get(ciphertext: string): string | undefined {
    return this.cache.get(ciphertext);
  }

  set(ciphertext: string, plaintext: string): void {
    this.cache.set(ciphertext, plaintext);
    this.notifySubscribers();
  }

  async prefetch(_ciphertext: string, _keyring: TransitKeyring): Promise<void> {}

  clear(): void {
    this.cache.clear();
    this.notifySubscribers();
  }

  subscribe(cb: () => void): () => void {
    this.subscribers.add(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  get size(): number {
    return this.cache.size;
  }

  private notifySubscribers(): void {
    for (const cb of this.subscribers) cb();
  }
}

export const decryptionCache = new DecryptionCache();
