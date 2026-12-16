import { AsyncLocalStorage } from 'async_hooks';
import type { EncryptBatchItem } from './types';

/**
 * How values are encrypted for storage in a context that must not send plaintext to the
 * encryption service: the workflow worker's jobs (workflowsV2/encryption/workflowTransit.ts).
 * Inside `runWithSealedWrites`, the provider's `encryptBatch` hands its items to `writer` in
 * place of `server/batch-encrypt`, so every write the database layer encrypts, in any service a
 * step calls, takes the sealed path. Outside, nothing changes.
 */
export type SealedWriter = (items: EncryptBatchItem[]) => Promise<string[]>;

const sealedWriterContext = new AsyncLocalStorage<SealedWriter>();

export function runWithSealedWrites<T>(writer: SealedWriter, fn: () => T): T {
  return sealedWriterContext.run(writer, fn);
}

export function currentSealedWriter(): SealedWriter | undefined {
  return sealedWriterContext.getStore();
}
