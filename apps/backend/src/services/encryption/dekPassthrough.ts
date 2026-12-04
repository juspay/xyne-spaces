import { AsyncLocalStorage } from 'async_hooks';

const dekPassthroughContext = new AsyncLocalStorage<boolean>();

export function runWithDekPassthrough<T>(fn: () => T): T {
  return dekPassthroughContext.run(true, fn);
}

/**
 * Runs `fn` with DEK passthrough off, inside a request that has it on: rows read there come back
 * opened, for the few server-side consumers that need a stored field's plaintext (a ticket's
 * opening email draft).
 */
export function runWithoutDekPassthrough<T>(fn: () => T): T {
  return dekPassthroughContext.run(false, fn);
}

export function isDekPassthrough(): boolean {
  return dekPassthroughContext.getStore() ?? false;
}
