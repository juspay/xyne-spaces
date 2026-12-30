/**
 * Scope tokens for Bull jobs, for every queue at once: a job carries a scope token for the workspace it is queued
 * from.
 *
 * - Queuing (`add` / `addBulk`):
 *   - where this process can sign (the backend's API pods), a token `{ wid, sub: 'job:<queue>' }` is signed for the
 *     context's workspace (or, inside a running job or internal hop, its token's);
 *   - in a worker, the running job's token is copied.
 *   The token travels in the job's data (`__scope`). A job queued with no workspace to sign for, or in a worker
 *   outside any job, is queued without one.
 * - Running (`process`): the token is taken out of the job's data. With one that verifies (SCOPE_TOKEN_SIGNING_KEY's
 *   public half, or SCOPE_TOKEN_VERIFY_KEY in a worker), the handler runs inside `runWithJobScope`, so internal service
 *   calls made by the job send it, and its `wid` is the workspace the job's DB access is for
 *   (database/tenant/jobWorkspace.ts). Without one, the handler runs as it did before tokens.
 *
 * SCOPE-COMPAT (utils/scopeCompat.ts): the token is optional on both sides.
 */
import Bull from 'bull';
import { currentWorkspaceId } from '@/database/tenant/context';
import { JobWorkspaceError, runWithJobWorkspace } from '@/database/tenant/jobWorkspace';
import { canMintScopeTokens, canVerifyScopeTokens, mintScopeToken, scopeTokenWorkspace, verifyScopeToken } from '@/services/encryption/scopeToken';
import { currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { scopeCompat } from '@/utils/scopeCompat';

/** Where a job's token travels in its data. */
export const JOB_SCOPE_FIELD = '__scope';

/** Job data as queued: what the caller gave, with the job's token when it has one. */
export type ScopedJobData<D> = D & { [JOB_SCOPE_FIELD]?: string };

export class JobScopeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobScopeRefused';
  }
}

type Handler = (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) => unknown;
type QueueProto = {
  name: string;
  add: (...args: unknown[]) => unknown;
  addBulk: (jobs: Array<{ name?: string; data: unknown; opts?: Bull.JobOptions }>) => unknown;
  process: (...args: unknown[]) => unknown;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v);

/**
 * The scope token for work queued now on `queue`, or undefined when there is none to give it:
 * - signed here where this process can sign, for the context's workspace (or, inside a running job or internal
 *   hop, the running token's, once it verifies);
 * - in a worker, the running job's token, when the work is queued in that token's workspace.
 */
export function jobScopeToken(queue: string): string | undefined {
  const running = currentJobScopeToken();
  const context = currentWorkspaceId();
  if (canMintScopeTokens()) {
    // With no context, the running token's workspace is what gets signed for: it is read only once it checks out (an
    // internal hop's token came from another service).
    const wid = context ?? (running ? verifyScopeToken(running)?.wid : undefined);
    if (wid) return mintScopeToken({ wid, sub: `job:${queue}` });
    // SCOPE-COMPAT: queued without a token.
    scopeCompat('job-queued-without-token', queue, () => new JobScopeRefused(`A job on ${queue} is queued with no workspace context`));
    return undefined;
  }
  // A worker never queues its job's token for work in another workspace (a step inside asSystem).
  if (running && (!context || context === scopeTokenWorkspace(running))) return running;
  // SCOPE-COMPAT: queued without a token.
  scopeCompat('job-queued-without-token', queue, () => new JobScopeRefused(`A job on ${queue} is queued outside a job with a scope token for its workspace`));
  return undefined;
}

/** `data` as queued on `queue`: with its token, when there is one and the data can carry it. */
function withToken(queue: string, data: unknown): unknown {
  if (!isPlainObject(data)) {
    // SCOPE-COMPAT: queued without a token.
    scopeCompat('job-queued-without-token', queue, () => new JobScopeRefused(`A job on ${queue} needs object data to carry its scope token`));
    return data;
  }
  const { [JOB_SCOPE_FIELD]: _token, ...rest } = data;
  const token = jobScopeToken(queue);
  return token ? { ...rest, [JOB_SCOPE_FIELD]: token } : rest;
}

/** Takes the token out of the job's data (handlers and validators never see it). */
function takeScope(job: Bull.Job): string | undefined {
  if (!isPlainObject(job.data) || !(JOB_SCOPE_FIELD in job.data)) return undefined;
  const { [JOB_SCOPE_FIELD]: token, ...rest } = job.data;
  job.data = rest;
  return typeof token === 'string' && token ? token : undefined;
}

/** `workspaceId`: the verified token's `wid`, the workspace the job's DB access is for (tenant/jobWorkspace.ts). */
export type RunScope = { token: string; queue: string; workspaceId?: string };

/** The scope a job runs in; undefined when it has no usable token and runs as it did before tokens. */
function scopeOf(queue: string, job: Bull.Job): RunScope | undefined {
  return adoptedScope(queue, takeScope(job), `Job ${String(job.id)} on ${queue}`);
}

/**
 * The scope work on `queue` runs in, given the token it was sent with (a job's, or an item the orchestrator was sent):
 * the token and its workspace once it verifies; undefined when there is no usable token (SCOPE-COMPAT: the work
 * runs as it did before tokens). `at` names the work in refusals.
 */
export function adoptedScope(queue: string, token: string | undefined, at: string): RunScope | undefined {
  if (!token) {
    // SCOPE-COMPAT: runs unscoped.
    scopeCompat('job-without-token', queue, () => new JobScopeRefused(`${at} has no scope token`));
    return undefined;
  }
  // The token's workspace scopes the job's DB access, so it is trusted only once its signature checks out.
  const claims = canVerifyScopeTokens() ? verifyScopeToken(token) : null;
  if (!claims) {
    // SCOPE-COMPAT: runs unscoped.
    scopeCompat('job-token-rejected', queue, () =>
      new JobScopeRefused(
        canVerifyScopeTokens()
          ? `${at}: its scope token does not verify, or has expired`
          : `${at}: scope tokens cannot be verified here (neither SCOPE_TOKEN_SIGNING_KEY nor SCOPE_TOKEN_VERIFY_KEY is set)`,
      ));
    return undefined;
  }
  return { token, queue, workspaceId: claims.wid };
}

/**
 * The workspace work sent with `scope` is done in: the token's. `named` is what the work itself names (an index job's or
 * item's `workspaceId`, a search's X-Workspace-Id); naming another workspace than the token is refused.
 * SCOPE-COMPAT: it goes on in the token's workspace.
 */
export function scopedWorkspace(scope: RunScope, named: string | undefined, at: string): string | undefined {
  const pin = scope.workspaceId;
  if (pin && named && named !== pin) {
    // SCOPE-COMPAT: the token's workspace is used.
    scopeCompat('job-other-workspace', scope.queue, () => new JobWorkspaceError({ queue: scope.queue, workspaceId: pin }, named, at));
  }
  return pin ?? named;
}

/** Runs `fn` in the job's scope: its token for internal calls, its workspace as the one its DB access is for. */
export function runInJobScope<T>({ workspaceId, ...scope }: RunScope, fn: () => T): T {
  return runWithJobScope(scope, () => runWithJobWorkspace(workspaceId ? { queue: scope.queue, workspaceId } : undefined, fn));
}

function wrapHandler(queue: QueueProto, handler: Handler): Handler {
  // Bull calls a handler with two parameters in callback style: keep the arity it looks at.
  if (handler.length >= 2) {
    return function (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) {
      let scope: RunScope | undefined;
      try {
        scope = scopeOf(queue.name, job);
      } catch (error) {
        return done ? done(error as Error) : Promise.reject(error);
      }
      return scope ? runInJobScope(scope, () => handler.call(this, job, done)) : handler.call(this, job, done);
    };
  }
  return function (this: unknown, job: Bull.Job) {
    let scope: RunScope | undefined;
    try {
      scope = scopeOf(queue.name, job);
    } catch (error) {
      return Promise.reject(error);
    }
    return scope ? runInJobScope(scope, () => handler.call(this, job)) : handler.call(this, job);
  };
}

let installed = false;

export function installJobScopeHooks(): void {
  if (installed) return;
  installed = true;
  const proto = (Bull as unknown as { prototype: QueueProto }).prototype;
  const add = proto.add;
  const addBulk = proto.addBulk;
  const process = proto.process;

  // Bull's add and addBulk return promises: a job that may not be queued rejects, as Bull's own failures do.
  proto.add = function (this: QueueProto, ...args: unknown[]) {
    // add(data, opts?) or add(name, data, opts?)
    const named = typeof args[0] === 'string' && args.length >= 2;
    const dataAt = named ? 1 : 0;
    try {
      args[dataAt] = withToken(this.name, args[dataAt]);
    } catch (error) {
      return Promise.reject(error);
    }
    return add.apply(this, args);
  };

  proto.addBulk = function (this: QueueProto, jobs) {
    let tokened: typeof jobs;
    try {
      tokened = jobs.map((j) => ({ ...j, data: withToken(this.name, j.data) }));
    } catch (error) {
      return Promise.reject(error);
    }
    return addBulk.call(this, tokened);
  };

  proto.process = function (this: QueueProto, ...args: unknown[]) {
    const last = args.length - 1;
    if (typeof args[last] === 'function') {
      args[last] = wrapHandler(this, args[last] as Handler);
    } else if (typeof args[last] === 'string') {
      // A sandboxed processor file runs in its own process, where its jobs' tokens never reach: refused when the
      // queue is set up.
      throw new JobScopeRefused(`Queue ${this.name} registers a sandboxed processor file: its jobs would run without their scope token`);
    }
    return process.apply(this, args);
  };
}

installJobScopeHooks();
