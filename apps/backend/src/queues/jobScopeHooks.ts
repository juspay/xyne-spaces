/**
 * Scope tokens for Bull jobs, for every queue at once.
 *
 * - Queuing (`add` / `addBulk`): in a deployment that can sign (the API pods), a job queued inside a
 *   workspace context gets a token for that workspace, valid around the job's run time (now + `delay`).
 *   In a worker, an immediate child job gets a copy of the running job's token; a delayed one gets none,
 *   since the parent's window would be over by the time it runs.
 * - Running (`process`): the job's token is taken out of its data and the handler runs inside
 *   `runWithJobScope`, so internal service calls made by the job send it.
 *
 * Repeatable jobs get no token: they run on the legacy path (see scopeContext.ts).
 */
import Bull from 'bull';
import { currentWorkspaceId } from '@/database/tenant/context';
import { canMintScopeTokens, mintScopeToken } from '@/services/encryption/scopeToken';
import { currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';

/** Where a job's token travels in its data. */
export const JOB_SCOPE_FIELD = '__scope';

type JobOptions = Bull.JobOptions | undefined;
type Handler = (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) => unknown;
type QueueProto = {
  name: string;
  add: (...args: unknown[]) => unknown;
  addBulk: (jobs: Array<{ name?: string; data: unknown; opts?: Bull.JobOptions }>) => unknown;
  process: (...args: unknown[]) => unknown;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v);

/** The token a job queued now on `queue` should carry, if any. */
export function scopeTokenForJob(queue: string, opts: JobOptions, now: number = Date.now()): string | undefined {
  if (opts?.repeat) return undefined;
  const delay = typeof opts?.delay === 'number' && opts.delay > 0 ? opts.delay : 0;
  if (canMintScopeTokens()) {
    const wid = currentWorkspaceId();
    if (!wid) return undefined;
    const ids = opts?.jobId != null ? [String(opts.jobId)] : undefined;
    return mintScopeToken({ wid, sub: `job:${queue}`, ids, runAt: now + delay }, now);
  }
  return delay > 0 ? undefined : currentJobScopeToken();
}

function withToken(data: unknown, token: string | undefined): unknown {
  return token && isPlainObject(data) ? { ...data, [JOB_SCOPE_FIELD]: token } : data;
}

/** Takes the token out of the job's data (handlers and validators never see it) and returns it. */
function takeToken(job: Bull.Job): string | undefined {
  if (!isPlainObject(job.data) || !(JOB_SCOPE_FIELD in job.data)) return undefined;
  const { [JOB_SCOPE_FIELD]: token, ...rest } = job.data;
  job.data = rest;
  return typeof token === 'string' && token ? token : undefined;
}

function wrapHandler(queue: QueueProto, handler: Handler): Handler {
  const run = (job: Bull.Job, fn: () => unknown) => runWithJobScope({ token: takeToken(job), queue: queue.name }, fn);
  // Bull calls a handler with two parameters in callback style: keep the arity it looks at.
  if (handler.length >= 2) {
    return function (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) {
      return run(job, () => handler.call(this, job, done));
    };
  }
  return function (this: unknown, job: Bull.Job) {
    return run(job, () => handler.call(this, job));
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

  proto.add = function (this: QueueProto, ...args: unknown[]) {
    // add(data, opts?) or add(name, data, opts?)
    const named = typeof args[0] === 'string' && args.length >= 2;
    const dataAt = named ? 1 : 0;
    const opts = args[dataAt + 1] as JobOptions;
    args[dataAt] = withToken(args[dataAt], scopeTokenForJob(this.name, opts));
    return add.apply(this, args);
  };

  proto.addBulk = function (this: QueueProto, jobs) {
    return addBulk.call(this, jobs.map((j) => ({ ...j, data: withToken(j.data, scopeTokenForJob(this.name, j.opts)) })));
  };

  proto.process = function (this: QueueProto, ...args: unknown[]) {
    const last = args.length - 1;
    // A string is a sandboxed processor file: it runs in its own process and is left as it is.
    if (typeof args[last] === 'function') args[last] = wrapHandler(this, args[last] as Handler);
    return process.apply(this, args);
  };
}

installJobScopeHooks();
