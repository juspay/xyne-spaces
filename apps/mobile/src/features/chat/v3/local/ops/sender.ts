import type { Zero } from '@rocicorp/zero';

import type { ChatDb } from '../db/open';
import { checksServerFirst, hydrateFor, mutateOp, rowOf, type OpArgs, type OpEntry } from './kinds';
import { rollbackRejected } from './reapply';
import { isCommitted, patchOp, pendingOps, removeOp, requeueSending } from './store';

/** What the screen that made an op wants to know; lost on a restart, so `onLost` stands in. */
export type OpCallbacks = { onFail: () => void; onSent?: () => void };

const callbacks = new Map<string, OpCallbacks>();
export const watchOp = (id: string, on: OpCallbacks): void => {
  callbacks.set(id, on);
};
export const unwatchOp = (id: string): void => {
  callbacks.delete(id);
};

// Ops this run handed to Zero and has no answer for yet, each with the send that owns it.
const inflight = new Map<string, object>();

// Records of actions this run's Zero sends itself (`journalOp`): only a later run sends them.
const journaled = new Set<string>();
export const markJournaled = (id: string): void => {
  journaled.add(id);
};
const followed = (id: string): boolean => inflight.has(id) || journaled.has(id);

/** Zero turned the record's action away before sending it: it is the sender's to send now. */
export function handOver(db: ChatDb, id: string): void {
  journaled.delete(id);
  patchOp(db, id, { state: 'queued' });
}

/** A newer action replaced this op: removed, and a send of it in progress stops where it is. */
export function dropOp(db: ChatDb, id: string): void {
  inflight.delete(id);
  journaled.delete(id);
  unwatchOp(id);
  removeOp(db, id);
}

/** What the sender needs from outside Zero; tests replace it. */
export type OpsEnv = {
  /** Whether the server already holds the op's end state (see `serverRowsHave`). */
  serverHas: (args: OpArgs) => Promise<boolean>;
  now?: () => number;
};

/** A client-side failure of an op this many times is a rejection: it cannot be valid. */
export const MAX_CLIENT_TRIES = 5;
const BACKOFF_MS = 1_000;
const BACKOFF_CAP_MS = 60_000;
const backoffMs = (retries: number): number =>
  Math.min(BACKOFF_CAP_MS, BACKOFF_MS * 2 ** (retries - 1));

// Wakes the sender for the earliest op that is waiting out its backoff.
let wake: ReturnType<typeof setTimeout> | null = null;
export function cancelOpsWake(): void {
  if (wake) clearTimeout(wake);
  wake = null;
}

/**
 * Zero was rebuilt or disconnected: its mutations are gone or will replay, so resend them. A
 * connection that returns also ends the backoff of the ops waiting on it.
 */
export function dropInflight(db: ChatDb): void {
  cancelOpsWake();
  inflight.clear();
  requeueSending(db, followed);
  for (const op of pendingOps(db)) {
    if (op.nextAttemptAt !== undefined || op.retries) {
      patchOp(db, op.id, { nextAttemptAt: undefined, retries: 0 });
    }
  }
}

/** Startup: `sending` ops from an earlier run were maybe never received; they are resent. */
export const requeueInterrupted = (db: ChatDb): void => requeueSending(db, followed);

// Zero retries a `zero` (transient) error itself, so only other errors are rejections.
export const isRejection = (error: unknown): boolean =>
  !(error && typeof error === 'object' && (error as { type?: unknown }).type === 'zero');

const messageOf = (error: unknown): string =>
  error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : String(error);

// Deleting what is already gone is what the user asked for (said by the server, not by Zero's copy).
// So is removing a bookmark that is gone, and changing one that is gone leaves nothing to change.
const isGone = (args: OpArgs, error: unknown): boolean =>
  (args.kind === 'delete' || (args.kind === 'bookmark' && args.mode !== 'add')) &&
  /not found/i.test(messageOf(error));

const connectionOf = (zero: Zero): string => zero.connection.state.current.name;

/**
 * The next op of each message, in the order they were made: an op waits for the earlier ones on
 * its row, and for its backoff after a failed send. `onLost` reports a rejected op nobody is
 * watching any more (made before a restart).
 */
export function runOps(zero: Zero, db: ChatDb, onLost: (op: OpEntry) => void, env: OpsEnv): void {
  cancelOpsWake();
  if (connectionOf(zero) !== 'connected') return;
  const now = (env.now ?? Date.now)();
  let wakeAt = Infinity;
  const seen = new Set<string>();
  for (const op of pendingOps(db)) {
    // This run's Zero sends its own records; one it never answers must not hold up the row.
    if (journaled.has(op.id)) continue;
    const row = rowOf(op.args);
    if (seen.has(row)) continue;
    seen.add(row);
    if (op.state !== 'queued' || !isCommitted(op.id) || inflight.has(op.id)) continue;
    const at = op.nextAttemptAt ?? 0;
    if (at > now) wakeAt = Math.min(wakeAt, at);
    else fire(zero, db, op, onLost, env);
  }
  if (wakeAt === Infinity) return;
  wake = setTimeout(() => {
    wake = null;
    runOps(zero, db, onLost, env);
  }, wakeAt - now);
}

function fire(
  zero: Zero,
  db: ChatDb,
  op: OpEntry,
  onLost: (op: OpEntry) => void,
  env: OpsEnv,
): void {
  const token = {};
  inflight.set(op.id, token);
  patchOp(db, op.id, { state: 'sending', tried: op.tried + 1 });

  // Only the send that owns the op may change it; a resend owns it from then on.
  const current = (): boolean => inflight.get(op.id) === token;
  const release = (): void => {
    if (current()) inflight.delete(op.id);
  };
  // The server has the end state, whichever send got it there.
  const done = (): void => {
    release();
    unwatchOp(op.id);
    removeOp(db, op.id);
  };
  // Waits out a backoff that doubles with each failure, so a failing op cannot spin.
  const requeue = (patch: { clientFails?: number } = {}): void => {
    if (!current()) return;
    release();
    const retries = (op.retries ?? 0) + 1;
    patchOp(db, op.id, {
      ...patch,
      state: 'queued',
      retries,
      nextAttemptAt: (env.now ?? Date.now)() + backoffMs(retries),
    });
  };
  const reject = (): void => {
    if (!current()) return;
    release();
    const watcher = callbacks.get(op.id);
    unwatchOp(op.id);
    removeOp(db, op.id);
    void rollbackRejected(db, op).catch((e: unknown) =>
      console.warn('[chat-ops] rollback failed:', e),
    );
    if (watcher) watcher.onFail();
    else onLost(op);
  };
  // An error on the client half means Zero turned the call away or its mutator threw, and it was
  // not pushed. A `zero` error, or an app error such as a message not loaded yet, waits and tries
  // again; an app error that keeps coming means the op is not valid.
  const failClient = (error: unknown): void => {
    if (!isRejection(error)) return requeue();
    // Loaded just before: a bookmark that is not there is gone, which is what the op wanted.
    if (op.args.kind === 'bookmark' && isGone(op.args, error)) return done();
    const fails = (op.clientFails ?? 0) + 1;
    console.warn('[chat-ops] mutator failed on the client:', messageOf(error));
    if (fails >= MAX_CLIENT_TRIES) return reject();
    requeue({ clientFails: fails });
  };
  // On the server half Zero retries a `zero` error itself; an app error is the server's no.
  const failServer = (error: unknown): void => {
    if (isGone(op.args, error)) return done();
    if (isRejection(error)) reject();
  };

  void (async (): Promise<void> => {
    // A resend may find the first send already landed, which a reaction cannot repeat.
    if (op.tried > 0 || checksServerFirst(op.args)) {
      try {
        if (await env.serverHas(op.args)) return done();
      } catch {
        return requeue();
      }
      if (!current()) return;
    }
    try {
      await hydrateFor(zero, op.args);
    } catch {
      return requeue();
    }
    if (!current()) return;
    let mutation;
    try {
      mutation = mutateOp(zero, op.args);
    } catch (error) {
      return failClient(error);
    }
    // A client error also fails the server half with the same error, but nothing was pushed.
    const clientFailed = mutation.client.then(
      r => {
        if (r.type !== 'error') return false;
        failClient(r.error);
        return true;
      },
      (error: unknown) => {
        failClient(error);
        return true;
      },
    );
    const server = async (error: unknown): Promise<void> => {
      if (!(await clientFailed)) failServer(error);
    };
    mutation.server.then(r => (r.type === 'error' ? server(r.error) : done()), server);
  })();
}
