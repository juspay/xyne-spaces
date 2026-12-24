/**
 * The scope token of the queued job being run. A worker holds no signing key: the token was signed when
 * the job was queued (in an API pod) and travels in the job's data. Everything the job does runs inside
 * `runWithJobScope`, so internal service calls send that token without any call site passing it.
 *
 * A job queued with no token (a repeatable cron job, a poll loop, or one queued by a worker with a delay)
 * runs with only its queue's name, which its calls send in place of a token.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

type JobScope = { token?: string; queue: string };

const storage = new AsyncLocalStorage<JobScope>();

export function runWithJobScope<T>(scope: JobScope, fn: () => T): T {
  return storage.run(scope, fn);
}

/** The token of the job being run, if it has one. */
export function currentJobScopeToken(): string | undefined {
  return storage.getStore()?.token;
}

/** The queue of the job being run, if any. */
export function currentJobQueue(): string | undefined {
  return storage.getStore()?.queue;
}
