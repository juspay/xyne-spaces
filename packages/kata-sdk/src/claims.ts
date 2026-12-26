import type { CustomObjectsApi } from "@kubernetes/client-node";

export const GROUP = "extensions.agents.x-k8s.io";
export const VERSION = "v1alpha1";
export const SANDBOX_CLAIMS_PLURAL = "sandboxclaims";

/** Claims with an owner this process made or found: findSessions gives only others. */
export const ownedClaims = new Set<string>();

const DELETE_TIMEOUT_MS = 30_000;
/** A list asked for before the claim was deleted may still have it. */
const FORGET_AFTER_MS = 60_000;
const RETRY_AFTER_MS = [5_000, 30_000, 2 * 60_000];
const RETRY_EVERY_MS = 5 * 60_000;
/** Claims being deleted again after a failure. */
const retrying = new Set<string>();

export interface Claim {
  k8sClient: CustomObjectsApi;
  namespace: string;
  name: string;
}

/** Delete a claim, once. One that is gone already counts as deleted. */
export async function deleteClaim({ k8sClient, namespace, name }: Claim): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      k8sClient.deleteNamespacedCustomObject({ group: GROUP, version: VERSION, namespace, plural: SANDBOX_CLAIMS_PLURAL, name }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Deleting SandboxClaim ${name} took too long.`)), DELETE_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if ((err as { code?: number }).code !== 404) throw err;
  } finally {
    clearTimeout(timer);
  }
  if (ownedClaims.has(name)) setTimeout(() => ownedClaims.delete(name), FORGET_AFTER_MS).unref();
}

/**
 * Keep trying to delete a claim, in the background, until `until`: its shutdownTime removes it then.
 * One another process may use too (`kept`) is tried a few times only, and then left to removeIdleSessions.
 */
export function deleteClaimLater(claim: Claim, { until, kept = false }: { until: number; kept?: boolean }): void {
  const key = `${claim.namespace}/${claim.name}`;
  if (retrying.has(key)) return;
  retrying.add(key);
  const next = (tried: number): void => {
    const delayMs = RETRY_AFTER_MS[tried] ?? (kept ? Infinity : RETRY_EVERY_MS);
    if (Date.now() + delayMs >= until) {
      retrying.delete(key);
      ownedClaims.delete(claim.name);
      return;
    }
    setTimeout(() => {
      deleteClaim(claim).then(() => retrying.delete(key), () => next(tried + 1));
    }, delayMs).unref();
  };
  next(0);
}

/** For the log: which claim wasn't deleted, and the API's status or the kind of error. */
export function logNotDeleted({ namespace, name }: Pick<Claim, "namespace" | "name">, err: unknown): void {
  const { code, name: kind } = err as { code?: number | string; name?: string };
  console.error(`Failed to delete SandboxClaim ${name} in ${namespace}: ${code ?? kind ?? "unknown error"}`);
}
