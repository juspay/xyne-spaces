import { currentWorkspaceId, withWorkspaceScope } from '@/database/tenant/context';

/**
 * A short-lived, process-wide cache for SDLC lookups keyed on an entity id (sdlcNavTarget.ts).
 *
 * The answer must be the same for every caller in a workspace, so each load runs at workspace
 * scope (`withWorkspaceScope`): no per-user rule decides it, and the per-user answer of the first
 * caller is never served to the rest. The workspace is part of the key, so one workspace's
 * cached answer is never served to another. A null is dropped rather than cached — it usually
 * means a row that has not been written yet, and a write-time stamp is permanent.
 */
export function memoizeInWorkspace<A, T>(
  keyOf: (arg: A) => string,
  load: (arg: A) => Promise<T>,
): (arg: A) => Promise<T> {
  const TTL_MS = 60_000;
  const MAX_ENTRIES = 5_000;
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return arg => {
    const key = `${currentWorkspaceId() ?? '-'}:${keyOf(arg)}`;
    const hit = entries.get(key);
    if (hit && Date.now() - hit.at <= TTL_MS) return hit.value;
    if (entries.size >= MAX_ENTRIES) entries.clear();
    // Awaited inside the scope: a query runs when awaited, not when built.
    const value = withWorkspaceScope(async () => await load(arg)).then(
      resolved => {
        if (resolved == null) entries.delete(key);
        return resolved;
      },
      (error: unknown) => {
        entries.delete(key);
        throw error;
      },
    );
    entries.set(key, { at: Date.now(), value });
    return value;
  };
}
