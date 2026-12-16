import type { Zero } from '@rocicorp/zero';

import type { ChatDb } from '../db/open';
import { storeActivityReads } from '../directory/activities';
import { storeListOp } from '../directory/lists';
import {
  checksServerFirst,
  hydrateFor,
  isRejection,
  messageOf,
  mutateOp,
  rowOf,
  type OpArgs,
  type OpEntry,
} from './kinds';
import { rollbackRejected } from './reapply';
import { sidebarWaitsOn } from './sidebarOps';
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
// Ops the server took whose local follow-up (storing an activity read or a list's change) is still
// being written: they stay `sending` until removed, and a reconnect meanwhile must not send them again.
const finishing = new Set<string>();
const followed = (id: string): boolean =>
  inflight.has(id) || journaled.has(id) || finishing.has(id);

/**
 * The server took the op: its effect is stored first (a mark-as-read, or the change on the stored
 * list it shows on), then it is removed, so the stored rows never show the state before it.
 */
export function finishOp(db: ChatDb, id: string, args: OpArgs): void {
  const stored = storeActivityReads(db, args) ?? storeListOp(db, args);
  if (!stored) return removeOp(db, id);
  finishing.add(id);
  void stored
    .catch((e: unknown) => console.warn('[chat-ops] storing what the op changed failed:', e))
    .finally(() => {
      finishing.delete(id);
      removeOp(db, id);
    });
}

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

// Deleting what is already gone is what the user asked for (said by the server, not by Zero's copy).
// So is removing a bookmark that is gone, and changing one that is gone leaves nothing to change.
// An activity Zero does not hold after loading my unread ones is read already, or gone. So is a
// draft deleted, or a scheduled message cancelled, that is not there.
const isGone = (args: OpArgs, error: unknown): boolean =>
  (args.kind === 'delete' ||
    args.kind === 'activityRead' ||
    args.kind === 'draftDelete' ||
    args.kind === 'scheduledCancel' ||
    (args.kind === 'bookmark' && args.mode !== 'add')) &&
  /not found/i.test(messageOf(error));

const connectionOf = (zero: Zero): string => zero.connection.state.current.name;

/**
 * The next op of each message, in the order they were made: an op waits for the earlier ones on
 * its row (and on the rows it also waits on, see `sidebarWaitsOn`), and for its backoff after a
 * failed send. `onLost` reports a rejected op nobody is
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
    const rows = [rowOf(op.args), ...sidebarWaitsOn(op.args)];
    const waits = rows.some(row => seen.has(row));
    // A waiting op holds its rows too, so the ops after it stay behind it.
    rows.forEach(row => seen.add(row));
    if (waits) continue;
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
    finishOp(db, op.id, op.args);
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
    // Loaded just before: a bookmark (my unread activity, draft, pending scheduled message) not
    // there is gone, as the op wanted. A message may just not be loaded.
    if (op.args.kind !== 'delete' && isGone(op.args, error)) return done();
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
