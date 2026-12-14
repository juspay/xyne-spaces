import type { ChatDb, Exec } from '../db/open';
import { applyPlanIn, copyOf } from '../mutations/patchStored';
import { notifyScope } from '../scope';
import { planOf, rowOf, type OpEntry } from './kinds';
import { isCommitted, opsForChannel, pendingOps, restampApplied } from './store';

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

/**
 * A rejected op's rows go back to how they were before it, with the later pending ops on the same
 * message put back on top, as if it had never been made. A row is restored while it is still what
 * the op and those later ops wrote; one the server changed since is left to the server.
 */
export async function rollbackRejected(db: ChatDb, op: OpEntry): Promise<void> {
  const later = pendingOps(db).filter(
    o => o.id !== op.id && rowOf(o.args) === rowOf(op.args) && isCommitted(o.id),
  );
  const restored = new Set<string>();
  await db.write(async exec => {
    for (const a of [...op.applied].reverse()) {
      // The row as the later ops left it, each patched on top of the one before.
      let top = a.after;
      for (const o of later) {
        const b = o.applied.find(x => x.scope === a.scope && x.id === a.id);
        if (b && b.json === top) top = b.after;
      }
      const now = (await copyOf(exec, a.scope, a.id))?.json ?? null;
      if (now !== top) continue;
      if (now === null) {
        await exec('INSERT INTO items (scope, id, createdAt, json) VALUES (?,?,?,?)', [
          a.scope,
          a.id,
          a.createdAt,
          a.json,
        ]);
      } else {
        await exec('UPDATE items SET json=? WHERE scope=? AND id=?', [a.json, a.scope, a.id]);
      }
      restored.add(a.scope);
    }
    for (const scope of restored) {
      for (const o of later) {
        const plan = planOf(o.args);
        if (!plan) continue;
        const reapplied = await applyPlanIn(exec, plan, scope);
        if (reapplied.length > 0) await restampApplied(exec, db, o.id, reapplied);
      }
    }
  });
  restored.forEach(notifyScope);
}
