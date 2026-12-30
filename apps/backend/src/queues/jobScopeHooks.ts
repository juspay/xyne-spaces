/**
 * Scope tokens for Bull jobs, for every queue at once. Every queue is declared in queues/registry.ts, and each
 * of its jobs carries a scope token for the workspace it is queued from.
 *
 * - Queuing (`add` / `addBulk`):
 *   - where this process can sign (the backend's API pods), a token `{ wid, sub: 'job:<queue>' }` is signed for the
 *     context's workspace (or, inside a running job or internal hop, its token's);
 *   - in a worker, the running job's token is copied. A worker with no running token cannot queue a job.
 *   The token travels in the job's data (`__scope`).
 * - Running (`process`): it is taken out of the job's data, and a job is refused without a token or with one that
 *   does not verify (TOKEN_SIGNING_KEY's public half, or TOKEN_VERIFY_KEY in a worker); the handler runs inside
 *   `runWithJobScope`, so internal service calls made by the job send its token. The token's `wid` is the only
 *   workspace the handler may open a DB scope for (database/tenant/jobWorkspace.ts), except inside asSystem.
 *
 * A queue missing from the registry is refused. A queue in DISABLED_QUEUES drops its adds and starts no processor.
 */
import Bull from 'bull';
import { currentWorkspaceId } from '@/database/tenant/context';
import { runWithJobWorkspace } from '@/database/tenant/jobWorkspace';
import { canMintScopeTokens, canVerifyScopeTokens, isAccessToken, mintScopeToken, verifyScopeToken } from '@/services/encryption/scopeToken';
import { verifyForwardedToken } from '@/services/forwardedScopeToken';
import { currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { DISABLED_QUEUES, isDeclaredQueue } from './registry';
import { logger } from '@/utils/logger';

/** Where a job's token travels in its data. */
export const JOB_SCOPE_FIELD = '__scope';

/** Job data as queued: what the caller gave, with the job's token. */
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
 * The scope token for work queued now on `queue`:
 * - signed here where this process can sign, for the context's workspace (or, inside a running job or internal
 *   hop, the running token's, once it verifies);
 * - in a worker, the running job's token.
 * Throws when there is no workspace to sign for, or no running token to copy.
 */
export function jobScopeToken(queue: string): string {
  const running = currentJobScopeToken();
  if (canMintScopeTokens()) {
    // With no context, the running token's workspace is what gets signed for: it is read only once it checks out (an
    // internal hop's token came from another service).
    const wid = currentWorkspaceId() ?? (running ? verifiedRunning(queue, running) : undefined);
    if (!wid) throw new JobScopeRefused(`A job on ${queue} is queued with no workspace context`);
    return mintScopeToken({ wid, sub: `job:${queue}` });
  }
  // A worker never queues a user's access token: it would sit in Redis for as long as the job waits.
  if (!running || isAccessToken(running)) {
    throw new JobScopeRefused(`A job on ${queue} is queued outside a job with a scope token`);
  }
  return running;
}

/** The workspace of the running token, once it checks out; throws when it does not. */
function verifiedRunning(queue: string, running: string): string | undefined {
  const claims = verifyForwardedToken(running);
  if (!claims) throw new JobScopeRefused(`A job on ${queue} is queued under a scope token that does not verify`);
  return claims.wid;
}

/** `data` as queued on `queue`: with its token. */
function withToken(queue: string, data: unknown): unknown {
  if (!isDeclaredQueue(queue)) throw new JobScopeRefused(`Queue ${queue} is not declared in queues/registry.ts`);
  if (!isPlainObject(data)) throw new JobScopeRefused(`A job on ${queue} needs object data to carry its scope token`);
  const { [JOB_SCOPE_FIELD]: _token, ...rest } = data;
  return { ...rest, [JOB_SCOPE_FIELD]: jobScopeToken(queue) };
}

/** Takes the token out of the job's data (handlers and validators never see it). */
function takeScope(job: Bull.Job): string | undefined {
  if (!isPlainObject(job.data) || !(JOB_SCOPE_FIELD in job.data)) return undefined;
  const { [JOB_SCOPE_FIELD]: token, ...rest } = job.data;
  job.data = rest;
  return typeof token === 'string' && token ? token : undefined;
}

/** `workspaceId`: the verified token's `wid`, the one workspace the job's DB access may open (tenant/jobWorkspace.ts). */
type RunScope = { token: string; queue: string; workspaceId?: string };

/** The scope a job runs in, or why it may not run. */
function scopeOf(queue: string, job: Bull.Job): RunScope | JobScopeRefused {
  const token = takeScope(job);
  if (!isDeclaredQueue(queue)) return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: the queue is not declared in queues/registry.ts`);
  if (!token) return new JobScopeRefused(`Job ${String(job.id)} on ${queue} has no scope token`);
  // The token's workspace scopes the job's DB access, so it is trusted only once its signature checks out.
  if (!canVerifyScopeTokens()) {
    return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: scope tokens cannot be verified here (neither TOKEN_SIGNING_KEY nor TOKEN_VERIFY_KEY is set)`);
  }
  const claims = verifyScopeToken(token);
  if (!claims) return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: its scope token does not verify`);
  return { token, queue, workspaceId: claims.wid };
}

/** Runs `fn` in the job's scope: its token for internal calls, its workspace as the only one its DB access may open. */
function runInJobScope<T>({ workspaceId, ...scope }: RunScope, fn: () => T): T {
  return runWithJobScope(scope, () => runWithJobWorkspace(workspaceId ? { queue: scope.queue, workspaceId } : undefined, fn));
}

function wrapHandler(queue: QueueProto, handler: Handler): Handler {
  // Bull calls a handler with two parameters in callback style: keep the arity it looks at.
  if (handler.length >= 2) {
    return function (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) {
      const scope = scopeOf(queue.name, job);
      if (scope instanceof JobScopeRefused) return done ? done(scope) : Promise.reject(scope);
      return runInJobScope(scope, () => handler.call(this, job, done));
    };
  }
  return function (this: unknown, job: Bull.Job) {
    const scope = scopeOf(queue.name, job);
    if (scope instanceof JobScopeRefused) return Promise.reject(scope);
    return runInJobScope(scope, () => handler.call(this, job));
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
    if (DISABLED_QUEUES.has(this.name)) return Promise.resolve(undefined);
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
    if (DISABLED_QUEUES.has(this.name)) return Promise.resolve([]);
    let tokened: typeof jobs;
    try {
      tokened = jobs.map((j) => ({ ...j, data: withToken(this.name, j.data) }));
    } catch (error) {
      return Promise.reject(error);
    }
    return addBulk.call(this, tokened);
  };

  proto.process = function (this: QueueProto, ...args: unknown[]) {
    if (DISABLED_QUEUES.has(this.name)) return Promise.resolve();
    const last = args.length - 1;
    if (typeof args[last] === 'function') {
      args[last] = wrapHandler(this, args[last] as Handler);
    } else if (typeof args[last] === 'string') {
      // A sandboxed processor file runs in its own process: its jobs' tokens never reach its calls.
      logger.warn('[SCOPE] sandboxed Bull processor: its jobs run without their scope token', { queue: this.name });
    }
    return process.apply(this, args);
  };
}

installJobScopeHooks();
