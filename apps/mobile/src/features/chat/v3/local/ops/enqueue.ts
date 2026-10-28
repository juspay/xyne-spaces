import { v4 as uuidv4 } from 'uuid';

import type { ChatDb } from '../db/open';
import { applyPlanIn } from '../mutations/patchStored';
import { notifyScope } from '../scope';
import { planOf, type OpArgs, type OpEntry } from './kinds';
import { unwatchOp, watchOp, type OpCallbacks } from './sender';
import { abortOp, beginOp, commitOp, insertOpIn } from './store';

/**
 * Makes a row mutation durable: the local patch and the op are one SQLite transaction, so the
 * change shows at once and is still owed to the server after a restart or a Zero rebuild.
 * The op sender hands it to Zero while connected. `onSent` runs once it is stored; `onFail`
 * when the server rejects it for good (after the rows are put back) or it cannot be stored.
 */
export function enqueueOp(db: ChatDb, args: OpArgs, on: OpCallbacks): void {
  const plan = planOf(args);
  const entry: OpEntry = {
    id: uuidv4(),
    createdAt: Date.now(),
    state: 'queued',
    tried: 0,
    applied: [],
    args,
  };
  watchOp(entry.id, on);
  beginOp(db, entry);
  db.write(async exec => {
    const applied = plan ? await applyPlanIn(exec, plan) : [];
    const stored = { ...entry, applied };
    await insertOpIn(exec, stored);
    return stored;
  }).then(
    stored => {
      commitOp(db, stored);
      new Set(stored.applied.map(a => a.scope)).forEach(notifyScope);
      on.onSent?.();
    },
    (error: unknown) => {
      console.warn('[chat-ops] could not store op:', error);
      unwatchOp(entry.id);
      abortOp(db, entry.id);
      on.onFail();
    },
  );
}
