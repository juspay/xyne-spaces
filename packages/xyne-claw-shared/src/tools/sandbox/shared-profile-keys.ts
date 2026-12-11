/**
 * The profile keys of the shared read-only sandboxes.
 *
 * These profiles are lists only. They are signed fetch-only, are never a sandbox of their own
 * on the normal path (sandbox-create, sandbox-run, sandbox-repo-setup refuse them), and a
 * workspace cannot save a profile under one of these keys. Kept here, not in repo-configs.ts,
 * because deployments ship their own copy of that file.
 */

/** The profile whose list the shared read-only sandbox (sbx-git) is created with (resolveSbxGit in tools.ts). */
export const SHARED_SANDBOX_PROFILE_KEY = "sbx-git";

/** Every shared read-only sandbox's profile key: the one above, and the public repositories' one. */
export const SHARED_SANDBOX_PROFILE_KEYS: readonly string[] = [SHARED_SANDBOX_PROFILE_KEY, "sbx-git-public"];

export function isSharedSandboxProfileKey(key: unknown): boolean {
  return typeof key === "string" && SHARED_SANDBOX_PROFILE_KEYS.includes(key);
}
