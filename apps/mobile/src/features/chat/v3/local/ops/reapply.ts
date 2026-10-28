import type { ChatDb, Exec } from '../db/open';
import { applyPlanIn } from '../mutations/patchStored';
import { planOf } from './kinds';
import { isCommitted, opsForChannel, restampApplied } from './store';

/**
 * Inside a sync write that stored server rows of `scope`: puts the pending ops' patches back on
 * them, and moves each op's undo record onto the new server row. The server's row is the one from
 * before the op until it processes it, and a reader must never see that row replace the user's
 * change. An op whose own write has not committed is left to that write, which patches the rows
 * as they are by then. Free when no op is pending.
 */
export async function reapplyPending(exec: Exec, db: ChatDb, scope: string): Promise<void> {
  const channelId = scope.split(':')[1];
  if (!channelId) return;
  for (const op of opsForChannel(db, channelId)) {
    if (!isCommitted(op.id)) continue;
    const plan = planOf(op.args);
    if (!plan) continue;
    const reapplied = await applyPlanIn(exec, plan, scope);
    if (reapplied.length > 0) await restampApplied(exec, db, op.id, reapplied);
  }
}
