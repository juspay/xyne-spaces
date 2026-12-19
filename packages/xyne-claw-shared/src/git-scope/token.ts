/**
 *
 * Human explanation of this file :
 *
 * GitScopePayload  -> what one sandbox's list says: which claim it is for, its times, its repos
 * VerifiedGitScope -> the same, after git-gateway checked it; the only thing decideGitRequest takes
 * GIT_SCOPE_VERSION, GIT_SCOPE_CLOCK_SKEW_SECONDS, GIT_SCOPE_MAX_LIFETIME_SECONDS -> the form's version and its time limits
 *
 * Why this is required : the vault signs a list for one sandbox claim, and git-gateway checks that signature and every
 * rule before it lets a request use the list. The list's words and time limits are written here once.
 */

export const GIT_SCOPE_VERSION = 1;
/** How far in the future `iat` may be before the list is refused. `exp` gets no allowance. */
export const GIT_SCOPE_CLOCK_SKEW_SECONDS = 60;
/**
 * The longest a list may be valid (`exp` - `iat`): the longest sandbox lifetime (the shared sbx-git
 * sandbox, 24h) plus an hour. A longer list is refused when signed and when checked, so not even
 * the signer can issue one that outlives every sandbox.
 */
export const GIT_SCOPE_MAX_LIFETIME_SECONDS = 25 * 60 * 60;

export type GitScopeAccess = "rw" | "r";

export interface GitScopeRepo {
  /** Canonical `host/path`, see isCanonicalGitScopeRepo. */
  readonly repo: string;
  /** "rw" = fetch and push, "r" = fetch only. */
  readonly access: GitScopeAccess;
  /** "rw" only: the branches a push may touch. Absent = DEFAULT_PUSH_BRANCHES. See push-branches.ts. */
  readonly push?: readonly string[];
}

export interface GitScopePayload {
  readonly v: 1;
  /** SandboxClaim name. */
  readonly claim: string;
  /** SandboxClaim namespace. */
  readonly ns: string;
  /** Template the claim uses. */
  readonly tpl: string;
  /** Profile key the list was built from. */
  readonly profile: string;
  /** Unix seconds. */
  readonly iat: number;
  /** Unix seconds: the claim's end time. */
  readonly exp: number;
  readonly repos: readonly GitScopeRepo[];
}

declare const verifiedGitScope: unique symbol;
/** A list git-gateway checked: its signature, its form, its claim and its times. Only this type is accepted by decideGitRequest. */
export type VerifiedGitScope = GitScopePayload & { readonly [verifiedGitScope]: true };
