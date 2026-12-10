import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-run context that classifier call sites read without threading it through
 * every signature: the run's task, and a lazy view of the live transcript.
 * The transcript getter reads the session each time, so a tool executing
 * mid-loop sees every turn up to (and including) the call that invoked it.
 */
interface RunContext {
  task: string;
  /** The run's session id, when it has one (keys its encryption scope: run-encryption-scope.ts). */
  sessionId?: string;
  messages?: () => readonly unknown[];
}

const store = new AsyncLocalStorage<RunContext>();

export function pinRunTask(task: string, sessionId?: string): void {
  store.enterWith(sessionId ? { task, sessionId } : { task });
}

export function currentRunSessionId(): string | undefined {
  return store.getStore()?.sessionId;
}

export function currentRunTask(): string {
  return store.getStore()?.task ?? "";
}

/** Attach the live transcript to the run pinned by pinRunTask. No-op outside a run. */
export function attachRunMessages(getter: () => readonly unknown[] | undefined): void {
  const ctx = store.getStore();
  if (!ctx) return;
  ctx.messages = () => {
    try {
      return getter() ?? [];
    } catch {
      return [];
    }
  };
}

export function currentRunMessages(): readonly unknown[] {
  return store.getStore()?.messages?.() ?? [];
}
