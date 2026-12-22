/**
 *
 * Human explanation of this file :
 *
 * This folder is the "git scope": the list of repos ONE sandbox may use through git-gateway.
 *
 * repos.ts   -> profile to repo list (each address written one standard way)
 * token.ts   -> the form of a list, and its time limits
 * request.ts -> read a git request that reaches git-gateway, and allow or refuse it
 * push-branches.ts -> which branches of a repo a push may touch
 *
 * Why this is required : the vault signs the list and git-gateway checks it. Both must agree on what
 * may be on it, so the rules are written once, here (the vault has them in Rust, git_scope.rs).
 *
 * Flow : the runtime asks the data plane -> the vault reads the profile's repos and signs the list for
 * that one sandbox claim -> the runtime puts it on the claim -> git-gateway reads the claim, checks the
 * signature, and allows fetch/push only for repos on the list.
 *
 * The block below is the exact form of an entry, for anyone who needs to produce or read a list.
 */
/**
 * Git scope: the signed list of repositories ONE sandbox may fetch from or push
 * to through the git-gateway.
 *
 *   vault    reads the profile's repositories and signs the list for one SandboxClaim.
 *   runtime  puts it on the claim as an annotation. It only carries it.
 *   gateway  finds the caller's claim in its cluster, checks the list on it, then
 *              parseGitGatewayRequest(method, pathAndQuery)
 *              decideGitRequest(scope, request)
 *            and builds the upstream address from the `host` and `repo` that
 *            were checked, never from the request path it received.
 *
 * AN ENTRY is { "repo": string, "access": "rw" | "r" } with exactly those two members, and on an
 * "rw" entry optionally "push": string[]. No repo is on a list twice; a list may be empty.
 *
 *   access     "rw" = fetch and push, "r" = fetch only.
 *   push       the branches a push may touch, one or more, none twice: a branch name
 *              ("dev"), or the start of one followed by "*" ("fix/*"), never main, master or a
 *              branch whose name starts with release. Without it: "claw/*" only. See push-branches.ts.
 *              The vault signs "push" on an environment's "rw" repo whose admins named its branches; a
 *              list replaces "claw/*". A built-in's repos are "r", so they carry none.
 *   repo       the repository as "host/segment/segment[/segment...]": what
 *              normalizeRepoUrl (../tools/sandbox/repo-url.ts) returns for the
 *              repository's address. Its steps, in order:
 *                1. trim, lower-case, drop a leading "git+"
 *                2. "user@host:path" becomes "host/path"
 *                3. drop "scheme://", then "userinfo@", then anything from "?" or "#"
 *                4. host = the text before the first "/", without ":port" and
 *                   without one leading "ssh." or "www."
 *                5. path: drop trailing "/", then one trailing ".git";
 *                   "projects/P/repos/R[/...]" becomes "P/R"; drop a leading "scm/";
 *                   "A/B/(tree|blob|src|browse|pull|pulls|-)[/...]" becomes "A/B";
 *                   drop empty segments; fewer than two segments is not a repository
 *              A list entry must also be a value those steps leave unchanged,
 *              with a host of dot-separated labels (a-z 0-9 "-", not at a
 *              label's edge), segments of a-z 0-9 . _ ~ - that are not "." or
 *              "..", and at most 512 characters in all.
 */
export * from "./push-branches.js";
export * from "./repos.js";
export * from "./template-rule.js";
export * from "./token.js";
export * from "./request.js";
