import type { PromiseWithServerResult } from '@rocicorp/zero';

import { subscribeMutationRestore } from '@/src/zero/awaitMutation';
import type { ChatDb } from '../db/open';
import { applyPlan, rollbackApplied, type Applied, type Plan } from './patchStored';

const isThenable = (v: unknown): v is Promise<unknown> =>
  !!v && typeof (v as { then?: unknown }).then === 'function';

/** Calls `onFail` when a Zero mutation fails for good (not on a transient connection error). */
const watchMutation = (result: unknown, onFail: () => void): void => {
  const client = (result as { client?: unknown } | null)?.client;
  if (client !== undefined && isThenable((result as { server?: unknown }).server)) {
    subscribeMutationRestore(result as PromiseWithServerResult, onFail);
  } else if (isThenable(client)) {
    void client.catch(onFail);
  } else if (isThenable(result)) {
    void result.catch(onFail);
  }
};

/**
 * Local-first mutation: the plan changes the stored rows (and tells the screens) before `run`
 * hands the mutation to Zero, so the change shows at once and offline. The server's row later
 * overwrites it. If Zero throws or rejects, the rows go back (unless a newer write changed them)
 * and `onFail` runs. `onSent` runs once Zero accepted the call without throwing.
 * Without a database or plan this is just the mutation with failure reporting, run synchronously.
 */
export function mutateLocalFirst(
  db: ChatDb | null,
  plan: Plan | null,
  run: () => unknown,
  on: { onFail: () => void; onSent?: () => void },
): void {
  const send = (applied: Applied[]): void => {
    let failed = false;
    const fail = (): void => {
      if (failed) return;
      failed = true;
      if (db && applied.length > 0) {
        void rollbackApplied(db, applied).catch((error: unknown) => {
          console.warn('[chat-local] rollback failed:', error);
        });
      }
      on.onFail();
    };
    try {
      watchMutation(run(), fail);
    } catch {
      fail();
      return;
    }
    on.onSent?.();
  };
  if (!db || !plan) {
    send([]);
    return;
  }
  void applyPlan(db, plan)
    .catch((error: unknown): Applied[] => {
      console.warn('[chat-local] local mutation failed:', error);
      return [];
    })
    .then(send);
}
