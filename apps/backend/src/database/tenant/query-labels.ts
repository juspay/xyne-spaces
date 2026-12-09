/**
 * Labels for the ACL metric, handed from bypassAcl/base.ts to the ACL extension. On its own so that
 * neither has to import the other.
 */
import { AsyncLocalStorage } from 'async_hooks';

/** Keyed by callback: nested and concurrent transactions each keep their own name. */
const transactionNames = new WeakMap<object, string>();

/** Names the transaction that runs `fn`: the text before the first ':' of its reason. */
export function nameTransaction(fn: object, reason: string): void {
  const name = /^([A-Za-z_]\w{0,59}):/.exec(reason)?.[1];
  if (name) transactionNames.set(fn, name);
}

export function transactionName(fn: object): string {
  return transactionNames.get(fn) ?? 'unnamed';
}

const rawTables = new AsyncLocalStorage<string>();

/** Runs raw SQL with the tables it declared. Awaited inside: a Prisma query starts when awaited. */
export function withRawTables<T>(tables: readonly string[], fn: () => Promise<T>): Promise<T> {
  return rawTables.run(tables.join(','), async () => await fn());
}

/** The tables the running raw SQL declared, or `unknown`. */
export function currentRawTables(): string {
  return rawTables.getStore() || 'unknown';
}
