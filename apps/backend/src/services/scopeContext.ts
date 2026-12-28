/**
 * The scope token of the queued job (or internal hop) being run. A worker holds no signing key: the token was
 * signed when the job was queued (in an API pod), or derived for it by the backend, and travels in the job's
 * data. Everything the job does runs inside `runWithJobScope`, so internal service calls send that token
 * without any call site passing it.
 *
 * A job of a queue declared tokenless (queues/registry.ts) runs with no token, and can make no internal calls.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Parent } from '@/services/scopeParent';

type JobScope = { token?: string; queue: string; parent?: Parent };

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

/** The record the job being run is for (its token's `parent`), if known. */
export function currentJobParent(): Parent | undefined {
  return storage.getStore()?.parent;
}

/**
 * Runs `fn` with `parent` as the record its internal calls are for (the parent a scope token signed for them names,
 * services/scopeHeaders.ts), keeping the running job's token and queue. For work outside any job that knows its
 * record: a socket push names the message, ticket or notification it pushes.
 */
export function runWithScopeParent<T>(parent: Parent, fn: () => T): T {
  const current = storage.getStore();
  return storage.run({ token: current?.token, queue: current?.queue ?? 'no-job', parent }, fn);
}
