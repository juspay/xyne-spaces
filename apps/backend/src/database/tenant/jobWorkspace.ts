/**
 * The workspace a running Bull job works in: its scope token's `wid`, set by queues/jobScopeHooks.ts once the
 * token is verified and before the handler runs. While it is set, tenant/context.ts refuses to open a workspace
 * scope for any other workspace, except inside an asSystem block (the explicit way to cross workspaces).
 *
 * Only `wid` pins: a job whose token names only an org (org-wide work) runs with no pin. Requests, sweeps and
 * boot never set one. Kept apart from services/scopeContext.ts so the tenant layer reads it without importing
 * the services.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type JobWorkspace = { queue: string; workspaceId: string };

const storage = new AsyncLocalStorage<JobWorkspace | undefined>();

/** Runs `fn` as a job of `pin.queue` working in `pin.workspaceId`; `undefined` runs it unpinned. */
export function runWithJobWorkspace<T>(pin: JobWorkspace | undefined, fn: () => T): T {
  return storage.run(pin, fn);
}

/** The running job's workspace pin, if any. */
export function currentJobWorkspace(): JobWorkspace | undefined {
  return storage.getStore();
}

/** Thrown when a job opens a workspace scope for another workspace than its token's. */
export class JobWorkspaceError extends Error {
  constructor(pin: JobWorkspace, asked: string, opener: string) {
    super(
      `A job on ${pin.queue} works in workspace ${pin.workspaceId} but opened ${opener} for workspace ${asked}; ` +
        'work that crosses workspaces on purpose runs inside asSystem',
    );
    this.name = 'JobWorkspaceError';
  }
}
