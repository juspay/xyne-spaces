/**
 * Scope tokens for Bull jobs, for every queue at once. Every queue is declared in queues/registry.ts, and each
 * of its jobs carries a scope token for the one record it is for (`parentOf(data)`).
 *
 * - Queuing (`add` / `addBulk`):
 *   - where this process can sign (the backend's API pods), the parent's workspace must be the context's (or,
 *     inside a running job, its token's), and a token `{ wid, sub: 'job:<queue>', parent }` is signed. A parent
 *     being deleted (`gone`, registry.ts) may have no row any more: only one still in another workspace is refused;
 *   - in a worker, the running job's token is copied when it is for the same parent, and otherwise the backend
 *     derives one for the new parent from it (services/deriveScopeToken.ts), in the running token's workspace.
 *     A worker with no running token cannot queue such a job.
 *   A job is never queued for a workspace login (SIGN_OUT_PARENT_KIND: only sign-out names one).
 *   The token travels in the job's data (`__scope`), with the parent it is for (`__parent`).
 * - Running (`process`): both are taken out of the job's data, a job is refused without a token,
 *   with one that does not verify (TOKEN_SIGNING_KEY's public half, or TOKEN_VERIFY_KEY in a worker) or with one
 *   for another parent than `__parent`, or when the data's own parent (`parentOf`) is not `__parent`, or when a `gone`
 *   parent's row still exists in another workspace than the token's; the
 *   handler runs inside `runWithJobScope`, so internal service calls made by the job send its token. The token's `wid` is the only workspace the handler may open a DB scope for
 *   (database/tenant/jobWorkspace.ts), except inside asSystem.
 *
 * A queue missing from the registry is refused. A queue in DISABLED_QUEUES drops its adds and starts no processor.
 */
import Bull from 'bull';
import pLimit from 'p-limit';
import { currentWorkspaceId } from '@/database/tenant/context';
import { runWithJobWorkspace } from '@/database/tenant/jobWorkspace';
import {
  canMintScopeTokens,
  canVerifyScopeTokens,
  isAccessToken,
  mintScopeToken,
  scopeTokenParent,
  verifyScopeToken,
} from '@/services/encryption/scopeToken';
import { deriveScopeToken } from '@/services/deriveScopeToken';
import { verifyForwardedToken, type ForwardedClaims } from '@/services/forwardedScopeToken';
import { currentJobScopeToken, runWithJobScope } from '@/services/scopeContext';
import { formatParent, parseParent, SIGN_OUT_PARENT_KIND, workspaceOfParent, type Parent } from '@/services/scopeParent';
import { DISABLED_QUEUES, queueDefOf, type JobParent } from './registry';
import { logger } from '@/utils/logger';

/** Where a job's token travels in its data. */
export const JOB_SCOPE_FIELD = '__scope';
/** Where the parent the token is for travels in its data (`kind:id`). */
export const JOB_PARENT_FIELD = '__parent';

/** How many jobs of one addBulk get their token at once. */
const ADD_BULK_CONCURRENCY = 8;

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

const sameParent = (a: Parent | undefined | null, b: Parent): boolean => Boolean(a) && formatParent(a as Parent) === formatParent(b);

/**
 * The scope token for work queued now on `queue` for `parent`:
 * - signed here where this process can sign, when `parent` is in the context's workspace (or, inside a running
 *   job or internal hop, the running token's, once it verifies); a `gone` parent may have no row;
 * - in a worker, the running job's token when it is for `parent`, else one the backend derives from it.
 * Throws when the parent's workspace is not the one the work runs in, or there is nothing to sign or derive from.
 */
export async function childScopeToken(queue: string, { gone, ...parent }: JobParent): Promise<string> {
  const running = currentJobScopeToken();
  if (canMintScopeTokens()) {
    const context = currentWorkspaceId();
    // With no context, the running token's workspace is what gets signed for: it is read only once it checks out (an
    // internal hop's token came from another service).
    const workspace = context ?? (running ? verifiedRunning(queue, parent, running).wid : undefined);
    const wid = await checkedWorkspace(queue, parent, workspace, gone);
    return mintScopeToken({ wid, sub: `job:${queue}`, parent });
  }
  // A worker never queues a user's access token: it would sit in Redis for as long as the job waits.
  if (!running || isAccessToken(running)) {
    throw new JobScopeRefused(`A job on ${queue} for ${formatParent(parent)} is queued outside a job with a scope token`);
  }
  // The token's own parent, not the ambient one: a scope opened for another record (runWithScopeParent) keeps the token.
  if (sameParent(scopeTokenParent(running), parent)) return running;
  return deriveScopeToken(running, parent, { gone });
}

/** The checked claims of the running token; throws when it does not check out. */
function verifiedRunning(queue: string, parent: Parent, running: string): ForwardedClaims {
  const claims = verifyForwardedToken(running);
  if (!claims) {
    throw new JobScopeRefused(`A job on ${queue} for ${formatParent(parent)} is queued under a scope token that does not verify`);
  }
  return claims;
}

/** The workspace the work queuing a job for `parent` runs in; throws when there is none. */
function queuingWorkspace(queue: string, parent: Parent, workspace: string | undefined): string {
  if (!workspace) {
    throw new JobScopeRefused(`A job on ${queue} for ${formatParent(parent)} is queued with no workspace context`);
  }
  return workspace;
}

/**
 * The workspace of `parent`, when it is `expected` (the one the work runs in); throws otherwise. A `gone` parent's row
 * may already be deleted: then `expected` is returned.
 */
async function checkedWorkspace(queue: string, parent: Parent, expected: string | undefined, gone?: boolean): Promise<string> {
  const workspace = queuingWorkspace(queue, parent, expected);
  const wid = await workspaceOfParent(parent);
  if (wid !== workspace && !(gone && wid === null)) {
    throw new JobScopeRefused(`A job on ${queue} is for ${formatParent(parent)} in workspace ${wid ?? 'none'}, the work runs in ${workspace}`);
  }
  return workspace;
}

/** `data` as queued on `queue`: with its token and parent. */
async function withToken(queue: string, data: unknown): Promise<unknown> {
  const def = queueDefOf(queue);
  if (!def) throw new JobScopeRefused(`Queue ${queue} is not declared in queues/registry.ts`);
  if (!isPlainObject(data)) throw new JobScopeRefused(`A job on ${queue} needs object data to carry its scope token`);
  const { [JOB_SCOPE_FIELD]: _token, [JOB_PARENT_FIELD]: _parent, ...rest } = data;
  let parent: JobParent;
  try {
    parent = def.parentOf(rest);
  } catch (error) {
    throw new JobScopeRefused(`A job on ${queue} names no parent record: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parent?.kind || !parent.id) throw new JobScopeRefused(`A job on ${queue} names no parent record`);
  if (parent.kind === SIGN_OUT_PARENT_KIND) throw new JobScopeRefused(`A job on ${queue} may not be for a ${SIGN_OUT_PARENT_KIND}`);
  const token = await childScopeToken(queue, parent);
  return { ...rest, [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: formatParent(parent) };
}

/** Takes the token and parent out of the job's data (handlers and validators never see them). */
function takeScope(job: Bull.Job): { token?: string; parent?: string } {
  if (!isPlainObject(job.data) || !(JOB_SCOPE_FIELD in job.data || JOB_PARENT_FIELD in job.data)) return {};
  const { [JOB_SCOPE_FIELD]: token, [JOB_PARENT_FIELD]: parent, ...rest } = job.data;
  job.data = rest;
  return {
    token: typeof token === 'string' && token ? token : undefined,
    parent: typeof parent === 'string' && parent ? parent : undefined,
  };
}

/**
 * `workspaceId`: the verified token's `wid`, the one workspace the job's DB access may open (tenant/jobWorkspace.ts).
 * `gone`: the job is for a row being deleted (registry.ts JobParent).
 */
type RunScope = { token?: string; queue: string; parent?: Parent; workspaceId?: string; gone?: true };

/** The scope a job runs in, or why it may not run. */
function scopeOf(queue: string, job: Bull.Job): RunScope | JobScopeRefused {
  const { token, parent } = takeScope(job);
  const def = queueDefOf(queue);
  if (!def) return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: the queue is not declared in queues/registry.ts`);
  if (!token) return new JobScopeRefused(`Job ${String(job.id)} on ${queue} has no scope token`);
  // The token's workspace scopes the job's DB access, so it is trusted only once its signature checks out.
  if (!canVerifyScopeTokens()) {
    return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: scope tokens cannot be verified here (neither TOKEN_SIGNING_KEY nor TOKEN_VERIFY_KEY is set)`);
  }
  const claims = verifyScopeToken(token);
  if (!claims) return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: its scope token does not verify`);
  const tokenParent = parseParent(claims.parent);
  if (!tokenParent || !parent || formatParent(tokenParent) !== parent) {
    return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: its scope token is for another parent than ${parent ?? 'none'}`);
  }
  // The data must still name that parent: a token copied onto another job's data does not carry over.
  let named: JobParent;
  try {
    named = def.parentOf(job.data);
  } catch (error) {
    return new JobScopeRefused(`Job ${String(job.id)} on ${queue} names no parent record: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (formatParent(named) !== parent) {
    return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: its data is for ${formatParent(named)}, its scope token for ${parent}`);
  }
  return { token, queue, parent: tokenParent, workspaceId: claims.wid, ...(named.gone && { gone: true as const }) };
}

/** Why a job for a row being deleted may not run: the row still exists, in another workspace than its token's. */
async function goneRowRefusal(job: Bull.Job, { queue, parent, workspaceId }: RunScope): Promise<JobScopeRefused | undefined> {
  if (!parent) return undefined;
  const wid = await workspaceOfParent(parent);
  if (wid === null || wid === workspaceId) return undefined;
  return new JobScopeRefused(`Job ${String(job.id)} on ${queue}: ${formatParent(parent)} is in workspace ${wid}, its scope token for ${workspaceId ?? 'none'}`);
}

/** Calls `run` with the job's scope once it checks out (a `gone` parent's row is looked up first), else `fail`. */
function startJob(queue: string, job: Bull.Job, run: (scope: RunScope) => unknown, fail: (error: unknown) => unknown): unknown {
  const scope = scopeOf(queue, job);
  if (scope instanceof JobScopeRefused) return fail(scope);
  if (!scope.gone) return run(scope);
  return goneRowRefusal(job, scope).then((refused) => (refused ? fail(refused) : run(scope)), fail);
}

/** Runs `fn` in the job's scope: its token for internal calls, its workspace as the only one its DB access may open. */
function runInJobScope<T>({ workspaceId, gone: _gone, ...scope }: RunScope, fn: () => T): T {
  return runWithJobScope(scope, () => runWithJobWorkspace(workspaceId ? { queue: scope.queue, workspaceId } : undefined, fn));
}

function wrapHandler(queue: QueueProto, handler: Handler): Handler {
  // Bull calls a handler with two parameters in callback style: keep the arity it looks at.
  if (handler.length >= 2) {
    return function (this: unknown, job: Bull.Job, done?: Bull.DoneCallback) {
      return startJob(
        queue.name,
        job,
        (scope) => runInJobScope(scope, () => handler.call(this, job, done)),
        (error) => (done ? done(error as Error) : Promise.reject(error)),
      );
    };
  }
  return function (this: unknown, job: Bull.Job) {
    return startJob(queue.name, job, (scope) => runInJobScope(scope, () => handler.call(this, job)), (error) => Promise.reject(error));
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

  // Bull's add and addBulk return promises: the token is settled first, then the original is called.
  proto.add = function (this: QueueProto, ...args: unknown[]) {
    if (DISABLED_QUEUES.has(this.name)) return Promise.resolve(undefined);
    // add(data, opts?) or add(name, data, opts?)
    const named = typeof args[0] === 'string' && args.length >= 2;
    const dataAt = named ? 1 : 0;
    return withToken(this.name, args[dataAt]).then((data) => {
      args[dataAt] = data;
      return add.apply(this, args);
    });
  };

  proto.addBulk = function (this: QueueProto, jobs) {
    if (DISABLED_QUEUES.has(this.name)) return Promise.resolve([]);
    // A few tokens at a time: each may look its parent up in the DB, or ask the backend to derive one.
    const limit = pLimit(ADD_BULK_CONCURRENCY);
    return Promise.all(jobs.map((j) => limit(async () => ({ ...j, data: await withToken(this.name, j.data) })))).then((tokened) => addBulk.call(this, tokened));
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
