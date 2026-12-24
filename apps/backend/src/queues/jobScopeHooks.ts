/**
 * Scope tokens for Bull jobs, for every queue at once.
 *
 * - Queuing (`add` / `addBulk`): in a deployment that can sign (the backend), a job queued inside a
 *   workspace context gets a token for that workspace, valid around the job's run time (now + `delay`).
 *   Inside a running job, an immediate child job gets a copy of that job's token; a delayed one gets none,
 *   since the parent's window would be over by the time it runs.
 * - Running (`process`): the job's token is taken out of its data and the handler runs inside
 *   `runWithJobScope`, so internal service calls made by the job send it.
 *
 * Every job is meant to carry a token. While ENABLE_DB_ENCRYPTION is on, ENC_SCOPE_JOB_TOKENS decides what
 * happens to one that has none: `log` lets it through and logs it (once an hour per queue and place), `enforce`
 * refuses it, both when it is queued and when it is run. Queues in TOKENLESS_QUEUES, and jobs queued by a job
 * of theirs, are let through with a log line: their calls send the job's name (see scopeHeaders.ts) until their
 * trigger moves to the backend.
 */
import Bull from 'bull';
import { config } from '@/config/env';
import { currentWorkspaceId } from '@/database/tenant/context';
import { canMintScopeTokens, mintScopeToken } from '@/services/encryption/scopeToken';
import { currentJobQueue, currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { logger } from '@/utils/logger';

/** Where a job's token travels in its data. */
export const JOB_SCOPE_FIELD = '__scope';

/**
 * Queues whose jobs can't carry a token yet: repeatable jobs (system sweeps over every workspace, and schedules
 * a user made in one workspace), which are queued once and run many times. Remove a queue once its trigger runs
 * on the backend and queues tokened per-workspace jobs.
 */
export const TOKENLESS_QUEUES: ReadonlySet<string> = new Set([
  // system sweeps
  'assignment-drain',
  'eta-deadline-check',
  'stage-eta-deadline-check',
  'on-call-rotation',
  'recording-cleanup',
  'warm-user-registry',
  'gmail-poll',
  'gmail-watch-renewal',
  'watch-renewal',
  'meet-bot',
  'meet-transcript',
  'recap-cleanup',
  'desk-report-generation',
  'desk-report-cleanup',
  'instagram-token-refresh',
  'facebook-catch-up',
  'personalization-sync',
  // schedules made in one workspace
  'scheduled-messages',
  'workflows-cron',
]);

export class JobScopeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobScopeRefused';
  }
}

type JobOptions = Bull.JobOptions | undefined;
type Handler = (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) => unknown;
type QueueProto = {
  name: string;
  add: (...args: unknown[]) => unknown;
  addBulk: (jobs: Array<{ name?: string; data: unknown; opts?: Bull.JobOptions }>) => unknown;
  process: (...args: unknown[]) => unknown;
};
type Where = 'add' | 'process';

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v);

/** The token a job queued now on `queue` should carry, if any. */
export function scopeTokenForJob(queue: string, opts: JobOptions, now: number = Date.now()): string | undefined {
  if (opts?.repeat) return undefined;
  const delay = typeof opts?.delay === 'number' && opts.delay > 0 ? opts.delay : 0;
  const running = currentJobScopeToken();
  if (running && delay === 0) return running;
  if (canMintScopeTokens()) {
    const wid = currentWorkspaceId();
    if (!wid) return undefined;
    const ids = opts?.jobId != null ? [String(opts.jobId)] : undefined;
    return mintScopeToken({ wid, sub: `job:${queue}`, ids, runAt: now + delay }, now);
  }
  return undefined;
}

function mode(): 'off' | 'log' | 'enforce' {
  return config.enc.enableDbEncryption ? config.internal.scopeJobTokens : 'off';
}

const lastLogged = new Map<string, number>();
const LOG_EVERY_MS = 60 * 60 * 1000;

function logTokenless(queue: string, where: Where, reason: string, now: number): void {
  const key = `${where}:${queue}:${reason}`;
  const last = lastLogged.get(key);
  if (last !== undefined && now - last < LOG_EVERY_MS) return;
  lastLogged.set(key, now);
  logger.warn('[SCOPE] job without a scope token', {
    queue,
    where,
    reason,
    parentQueue: currentJobQueue() ?? null,
    signer: canMintScopeTokens(),
  });
}

/**
 * Whether a job on `queue` with no token may go on (queued, or run): always outside encryption and in `log`
 * mode; in `enforce` mode only on a TOKENLESS_QUEUES queue, or when queued by a job of one. Logs every case.
 */
export function allowTokenless(queue: string, where: Where, now: number = Date.now()): boolean {
  const m = mode();
  if (m === 'off') return true;
  const parent = currentJobQueue();
  const listed = TOKENLESS_QUEUES.has(queue) || (where === 'add' && parent !== undefined && TOKENLESS_QUEUES.has(parent));
  const reason = listed ? 'tokenless queue' : m === 'enforce' ? 'refused' : 'unlisted';
  logTokenless(queue, where, reason, now);
  return listed || m === 'log';
}

function withToken(queue: string, data: unknown, opts: JobOptions): unknown {
  // Only an object's data can carry the token.
  const token = isPlainObject(data) ? scopeTokenForJob(queue, opts) : undefined;
  if (token) return { ...(data as Record<string, unknown>), [JOB_SCOPE_FIELD]: token };
  if (!allowTokenless(queue, 'add')) {
    throw new JobScopeRefused(`A job queued on ${queue} needs a scope token: queue it inside a workspace context, with object data`);
  }
  return data;
}

/** Takes the token out of the job's data (handlers and validators never see it) and returns it. */
function takeToken(job: Bull.Job): string | undefined {
  if (!isPlainObject(job.data) || !(JOB_SCOPE_FIELD in job.data)) return undefined;
  const { [JOB_SCOPE_FIELD]: token, ...rest } = job.data;
  job.data = rest;
  return typeof token === 'string' && token ? token : undefined;
}

function wrapHandler(queue: QueueProto, handler: Handler): Handler {
  /** The job's token, taken out of its data; a refusal when it has none and may not run without. */
  const tokenOf = (job: Bull.Job): { token?: string; refused?: JobScopeRefused } => {
    const token = takeToken(job);
    if (!token && !allowTokenless(queue.name, 'process')) {
      return { refused: new JobScopeRefused(`Job ${String(job.id)} on ${queue.name} has no scope token`) };
    }
    return { token };
  };
  // Bull calls a handler with two parameters in callback style: keep the arity it looks at.
  if (handler.length >= 2) {
    return function (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) {
      const { token, refused } = tokenOf(job);
      if (refused) return done ? done(refused) : Promise.reject(refused);
      return runWithJobScope({ token, queue: queue.name }, () => handler.call(this, job, done));
    };
  }
  return function (this: unknown, job: Bull.Job) {
    const { token, refused } = tokenOf(job);
    if (refused) return Promise.reject(refused);
    return runWithJobScope({ token, queue: queue.name }, () => handler.call(this, job));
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
    args[dataAt] = withToken(this.name, args[dataAt], opts);
    return add.apply(this, args);
  };

  proto.addBulk = function (this: QueueProto, jobs) {
    return addBulk.call(this, jobs.map((j) => ({ ...j, data: withToken(this.name, j.data, j.opts) })));
  };

  proto.process = function (this: QueueProto, ...args: unknown[]) {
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
