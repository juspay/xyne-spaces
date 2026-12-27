import { STATUS_CODES } from "node:http";
import { createConfiguration, type ConfigurationOptions, type CustomObjectsApi } from "@kubernetes/client-node";
import { saidIn, shortened } from "./answers.js";

export const GROUP = "extensions.agents.x-k8s.io";
export const VERSION = "v1alpha1";
export const SANDBOX_CLAIMS_PLURAL = "sandboxclaims";

/** Claims with an owner this process made or found: findSessions gives only others. */
export const ownedClaims = new Set<string>();

const CALL_TIMEOUT_MS = 30_000;
/** A list asked for before the claim was deleted may still have it. */
const FORGET_AFTER_MS = 60_000;
const RETRY_AFTER_MS = [5_000, 30_000, 2 * 60_000];
const RETRY_EVERY_MS = 5 * 60_000;
/** Over 24 hours of tries, the longest a sandbox lives. */
const MAX_RETRIES = 300;
/** Claims being deleted again after a failure. */
const retrying = new Set<string>();

export interface Claim {
  k8sClient: CustomObjectsApi;
  namespace: string;
  name: string;
}

/** What `work` gives, or a failure after `ms`; `late` is called then. */
export async function within<T>(ms: number, what: string, work: Promise<T>, late: () => void = () => undefined): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${what} took too long.`));
          late();
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A call to the Kubernetes API, ended when it takes too long. `call` passes the options on. */
export async function answered<T>(what: string, call: (options: ConfigurationOptions) => Promise<T>): Promise<T> {
  const ended = new AbortController();
  const { middleware } = createConfiguration({
    promiseMiddleware: [{
      pre: async (request) => {
        request.setSignal(ended.signal);
        return request;
      },
      post: async (response) => response,
    }],
  });
  const answer = call({ middleware, middlewareMergeStrategy: "append" }).catch((err: unknown) => { throw apiError(what, err); });
  return within(CALL_TIMEOUT_MS, what, answer, () => ended.abort());
}

/** A failed call's error in one short line, with its `code`: the client's own message holds the whole answer. */
function apiError(what: string, err: unknown): Error {
  const { code: own, cause, body, message } = (err ?? {}) as { code?: unknown; cause?: { code?: unknown }; body?: unknown; message?: unknown };
  const code = own ?? cause?.code;
  let why: string;
  if (typeof code === "number") {
    const said = shortened((typeof body === "string" ? saidIn(body) : saidIn(JSON.stringify(body ?? {}))) ?? "");
    why = [code, STATUS_CODES[code], said && `(${said})`].filter(Boolean).join(" ");
  } else {
    // the address called comes before the reason
    why = typeof code === "string" ? code : shortened(String(message).split("reason: ").at(-1)!) || "no answer";
  }
  return Object.assign(new Error(`${what} failed: ${why}`), code !== undefined && { code });
}

/** The API said no: asking again gives the same answer. */
export function isRefusal(err: unknown): boolean {
  const code = Number((err as { code?: unknown } | null)?.code);
  return code >= 400 && code < 500 && code !== 429;
}

/** Delete a claim, once. One that is gone already counts as deleted. */
export async function deleteClaim({ k8sClient, namespace, name }: Claim): Promise<void> {
  try {
    await answered(`Deleting SandboxClaim ${name}`, (options) =>
      k8sClient.deleteNamespacedCustomObject({ group: GROUP, version: VERSION, namespace, plural: SANDBOX_CLAIMS_PLURAL, name }, options));
  } catch (err) {
    if ((err as { code?: number }).code !== 404) throw err;
  }
  if (ownedClaims.has(name)) setTimeout(() => ownedClaims.delete(name), FORGET_AFTER_MS).unref();
}

/**
 * Delete the claim of a sandbox that is to go, whoever uses it. When that fails it throws, and
 * unless `once`, tries again in the background until the claim is gone, or for a day: its
 * shutdownTime is past then. `once` is for a sandbox another process may take up, which only removeIdleSessions
 * and an idle timer delete later: they look whether it is used. `remove` is one try.
 */
export async function deleteForGood(claim: Claim, { once, remove = () => deleteClaim(claim) }: { once: boolean; remove?: () => Promise<void> }): Promise<void> {
  try {
    await remove();
  } catch (err) {
    logNotDeleted(claim, err);
    if (!once) retry(claim, remove);
    throw err;
  }
}

function retry({ namespace, name }: Claim, remove: () => Promise<void>): void {
  const key = `${namespace}/${name}`;
  if (retrying.has(key)) return;
  retrying.add(key);
  const next = (tried: number): void => {
    if (tried >= MAX_RETRIES) return void retrying.delete(key);
    setTimeout(() => {
      remove().then(() => retrying.delete(key), () => next(tried + 1));
    }, RETRY_AFTER_MS[tried] ?? RETRY_EVERY_MS).unref();
  };
  next(0);
}

/** For the log: which claim wasn't deleted, and the API's status or the kind of error. */
export function logNotDeleted({ namespace, name }: Pick<Claim, "namespace" | "name">, err: unknown): void {
  const { code, name: kind } = err as { code?: number | string; name?: string };
  console.error(`Failed to delete SandboxClaim ${name} in ${namespace}: ${code ?? kind ?? "unknown error"}`);
}
