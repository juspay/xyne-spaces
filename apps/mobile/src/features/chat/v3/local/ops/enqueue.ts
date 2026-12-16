import type { PromiseWithServerResult } from '@rocicorp/zero';
import { v4 as uuidv4 } from 'uuid';

import type { ChatDb } from '../db/open';
import { applyPlanIn } from '../mutations/patchStored';
import { notifyScope } from '../scope';
import { isRejection, planOf, rowOf, supersedes, type OpArgs, type OpEntry } from './kinds';
import {
  dropOp,
  finishOp,
  handOver,
  markJournaled,
  unwatchOp,
  watchOp,
  type OpCallbacks,
} from './sender';
import { abortOp, beginOp, commitOp, insertOpIn, opOf, pendingOps, removeOp } from './store';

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

/** Like V2, a failed list action (star, archive, mark-as-read) is not reported; its overlay goes. */
export const QUIET: OpCallbacks = { onFail: (): void => undefined };

/**
 * Stars or unstars a channel: the opposite of where its pending star and move ops end (a move into
 * a section unstars), else of `shown` (what the list shows now), so two quick taps undo each other.
 */
export function toggleStarLocal(db: ChatDb, channelId: string, shown: boolean): void {
  const rows = [`star:${channelId}`, `move:${channelId}`];
  const last = pendingOps(db)
    .filter(op => rows.includes(rowOf(op.args)))
    .at(-1)?.args;
  const moved = last?.kind === 'move' && last.sectionId !== null ? false : shown;
  const starred = last?.kind === 'star' ? last.starred : moved;
  enqueueOp(db, { kind: 'star', channelId, starred: !starred, timestamp: Date.now() }, QUIET);
}

const isThenable = (v: unknown): v is Promise<unknown> =>
  !!v && typeof (v as { then?: unknown }).then === 'function';

/**
 * For an action Zero sends at once (bookmark, reminder, read position): keeps a record of it until the
 * server answers. Zero holds unsent mutations in memory only, so one made offline would be lost
 * when the app closes; the record is what a later run sends instead (this run never does: its
 * Zero has it). Returns `mutation` unchanged; nothing is recorded without a database.
 */
export function journalOp<T>(db: ChatDb | null, args: OpArgs, mutation: T): T {
  const sent = mutation as Partial<PromiseWithServerResult> | null | undefined;
  if (!db || !isThenable(sent?.client) || !isThenable(sent?.server)) return mutation;
  const entry: OpEntry = {
    id: uuidv4(),
    createdAt: Date.now(),
    state: 'sending',
    // Handed to Zero: a later run checks the server before sending it again.
    tried: 1,
    applied: [],
    args,
  };
  if (supersedes(args)) {
    const row = rowOf(args);
    for (const op of pendingOps(db)) if (rowOf(op.args) === row) dropOp(db, op.id);
  }
  markJournaled(entry.id);
  beginOp(db, entry);
  db.write(exec => insertOpIn(exec, entry)).then(
    () => {
      // Answered or handed over meanwhile: memory holds what it is now.
      const now = opOf(db, entry.id);
      if (now) commitOp(db, now);
      else abortOp(db, entry.id);
    },
    (error: unknown) => {
      console.warn('[chat-ops] could not record op:', error);
      abortOp(db, entry.id);
    },
  );
  // Answered: nothing is owed (taken: its change is stored first, as the sender does). A `zero`
  // error is Zero's to retry, so the record stays for a later run. Turned away on the client
  // (often a row Zero has not loaded, as when offline since the app opened): never pushed, so the
  // sender sends it once connected, after loading those rows.
  const answered = (taken: boolean): void =>
    taken ? finishOp(db, entry.id, args) : removeOp(db, entry.id);
  // A client error also fails the server half with it, though nothing was pushed.
  const clientFailed = sent.client.then(
    r => r.type === 'error',
    () => true,
  );
  void clientFailed.then(failed => {
    if (failed && opOf(db, entry.id)) handOver(db, entry.id);
  });
  const onServer = async (settled: boolean, taken: boolean): Promise<void> => {
    if (settled && !(await clientFailed)) answered(taken);
  };
  sent.server.then(
    r => onServer(r.type !== 'error' || isRejection(r.error), r.type !== 'error'),
    (error: unknown) => onServer(isRejection(error), false),
  );
  return mutation;
}
