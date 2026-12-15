/**
 * Search indexing only: a worker that runs the Vespa workers and nothing else
 * (VESPA_WORKER_DECRYPT_ALL). Only then may DB read-decryption open every encrypted column
 * (private prisma-encryption-extension), because the Vespa gateway still needs the text; every
 * other process decrypts only the decrypt list. Temporary: removed once the Vespa gateway opens
 * the encrypted values itself.
 */
let searchIndexingOnly = false;

/** Called by the worker when it starts the Vespa workers alone; nothing else may call it. */
export function enterSearchIndexingOnlyMode(): void {
  searchIndexingOnly = true;
}

export function isSearchIndexingOnlyMode(): boolean {
  return searchIndexingOnly;
}
