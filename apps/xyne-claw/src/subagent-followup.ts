/**
 * subagent-followup.ts — primitives for the parent→subagent follow-up feature.
 *
 * A subagent flagged `supportsFollowUp` persists its child pi session under
 * sessions/{session key}/subagents/{name}/{handle}/, in the session of the run that
 * called it: it is saved, cleared, branched and forked with that. It returns the `handle`
 * to the parent as `session_id`. A later call passing that `session_id` RESUMES
 * the same child session (full prior context) instead of spawning a fresh one.
 *
 * This module holds the two pieces that must be correct in isolation and are
 * therefore unit-tested without the heavy subagent-tools module graph:
 *   1. handle validation — the value becomes a filesystem path segment, so it
 *      must be strictly validated to prevent traversal/injection.
 *   2. a per-handle async lock — two concurrent resumes of the same child
 *      session would interleave appends to one JSONL and corrupt it.
 */
import { randomUUID } from "node:crypto";
import { SessionLockRefusedError } from "./session-lock.js";


/**
 * A follow-up handle is a single, safe path segment. We mint them as
 * crypto.randomUUID(), so the accepted alphabet is intentionally narrow:
 * letters, digits, `_` and `-`, length 1–128. This rejects path separators,
 * `.`/`..` traversal, whitespace, and empty strings.
 */
export const SAFE_FOLLOWUP_HANDLE_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** True only for a string that is safe to use as a session-dir path segment. */
export function isValidFollowUpHandle(value: unknown): value is string {
  return typeof value === "string" && SAFE_FOLLOWUP_HANDLE_RE.test(value);
}

/** claw-auth's own UUID form (lib/conversation-kind.ts): a handle only one side accepts splits the run's records. */
const DELEGATION_HANDLE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** True for a handle an agent-to-agent call returned: always a UUID, the only form claw-auth lets a
 *  callee lock (its acl/policies/runtime.ts ownSession). Anything else starts a fresh session. */
export function isDelegationHandle(value: unknown): value is string {
  return typeof value === "string" && DELEGATION_HANDLE_RE.test(value);
}

/**
 * Run a delegation in the session `followUpId` names, or in a fresh one when it names none or
 * claw-auth says it is someone else's (nothing ran there). Returns the handle it did run under.
 */
export async function runDelegation<T>(
  followUpId: unknown,
  run: (handle: string) => Promise<T>,
): Promise<{ result: T; handle: string }> {
  if (isDelegationHandle(followUpId)) {
    try {
      return { result: await run(followUpId), handle: followUpId };
    } catch (err) {
      if (!(err instanceof SessionLockRefusedError)) throw err;
    }
  }
  const handle = randomUUID();
  return { result: await run(handle), handle };
}

// Serializes concurrent follow-up resumes on the SAME persisted child session
// directory. In-process is sufficient because a conversation is pinned to one
// pod per turn (the conversation lock already serializes across turns); the only
// contention is parallel same-handle resumes within a single parent turn.
const followUpHandleLocks = new Map<string, Promise<void>>();

/**
 * Acquire the lock for `key` (the absolute child session dir). Resolves once any
 * prior holder released. Returns a release function — call it exactly once
 * (in a finally). Callers awaiting the same key are served in FIFO order.
 */
export async function acquireFollowUpLock(key: string): Promise<() => void> {
  const prev = followUpHandleLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The tail of the chain is `next`: the following waiter awaits it.
  followUpHandleLocks.set(key, next);
  await prev.catch(() => {});
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release();
    // Best-effort cleanup: only drop the entry if no newer waiter replaced it.
    if (followUpHandleLocks.get(key) === next) followUpHandleLocks.delete(key);
  };
}
