/**
 *
 * Human explanation of this file :
 *
 * DEFAULT_PUSH_BRANCHES -> what a list with no branches on it means at the gateway: claw/* (lists signed before branchPrefix)
 * branchPrefix          -> the conversation's own claw/<tag>/: what a sandbox may push when its profile names no branches
 * NEVER_PUSH_BRANCHES   -> main and master: no sandbox pushes them, whatever its profile says
 * matchesPushPattern    -> does one pattern cover one branch name
 * coversBranchAnyCase   -> the same, ignoring case: what main, master and a default branch are checked with
 * isPushBranchPattern   -> is this text a pattern a profile may carry ("dev", "fix/*"; never "*" or "main")
 * mayPushRef            -> may a push touch this ref, given the repo's patterns
 *
 * Why this is required : "rw" says a sandbox may push to a repo, not where. A run that follows text from a
 * poisoned file or page could push to any branch the gateway's login can write, with nobody looking. So a
 * push may only touch the branches listed here; everything else, tags included, is refused.
 */

import { createHash } from "node:crypto";

/** What a list entry without `push` means. The vault always signs `push` on an "rw" entry (branchPrefix), so only older lists. */
export const DEFAULT_PUSH_BRANCHES: readonly string[] = Object.freeze(["claw/*"]);

/**
 * The branches a conversation's sandbox may push when its profile names none: "claw/<tag>/", the tag a hash
 * of the conversation, so no id shows in a branch name and one conversation's sandbox can't move or delete
 * another's branches. The vault signs `${prefix}*`; the runtime tells the agent the same prefix.
 */
export function branchPrefix(conversation: string): string {
  return `claw/${createHash("sha256").update(`claw-branch\n${conversation}`).digest("hex").slice(0, 10)}/`;
}

/** Nobody can allow these, an admin included: a sandbox's work reaches them through a reviewed pull request only. */
export const NEVER_PUSH_BRANCHES: readonly string[] = Object.freeze(["main", "master"]);

export const PUSH_BRANCH_PATTERN_HELP =
  'a branch name such as "dev", or a start followed by "*" such as "fix/*" (never "*" alone, and nothing that covers main or master)';

const MAX_PATTERN_LENGTH = 200;
const BRANCH_PREFIX = "refs/heads/";
const BRANCH_CHARS_RE = /^[A-Za-z0-9._/@+#=-]+$/;

/** At most this many patterns on one profile: the signed list has to stay under GIT_SCOPE_MAX_TOKEN_LENGTH. */
export const MAX_PUSH_PATTERNS = 32;

/** Characters and shapes git itself takes in a branch name; anything else is simply not allowed. */
function isPlainBranchText(text: string): boolean {
  return BRANCH_CHARS_RE.test(text) && !/^[/-]/.test(text) && !text.includes("//") && !text.includes("..") && !text.includes("/.") && !/\.lock(\/|$)/.test(text);
}

/** Does this pattern cover this branch (its name without "refs/heads/")? */
export function matchesPushPattern(pattern: string, branch: string): boolean {
  return pattern.endsWith("*") ? branch.length >= pattern.length && branch.startsWith(pattern.slice(0, -1)) : branch === pattern;
}

/** Could this pattern reach `branch` on a host that ignores case ("Main", "M*" for main)? */
export function coversBranchAnyCase(pattern: string, branch: string): boolean {
  return matchesPushPattern(pattern.toLowerCase(), branch.toLowerCase());
}

/**
 * A branch name without "refs/heads/", or the start of one followed by a single "*" at the very end
 * (which stands for one or more characters, "/" included). No other wildcard, and never "*" alone:
 * a sandbox is not given every branch of a repo. Nor one that covers main or master ("m*").
 */
export function isPushBranchPattern(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATTERN_LENGTH) return false;
  const start = value.endsWith("*") ? value.slice(0, -1) : value;
  // an empty start ("*" alone) is not branch text; "refs/heads/main" would silently match nothing
  if (!isPlainBranchText(start) || start.startsWith("refs/") || (!value.endsWith("*") && start.endsWith("/"))) return false;
  return !NEVER_PUSH_BRANCHES.some((branch) => coversBranchAnyCase(value, branch));
}

/**
 * May a push create, move or delete `ref` (the full name, as git sends it)? Only a branch can be
 * allowed. `patterns` is the list entry's `push`; undefined means DEFAULT_PUSH_BRANCHES.
 */
export function mayPushRef(ref: string, patterns: readonly string[] = DEFAULT_PUSH_BRANCHES): boolean {
  if (!ref.startsWith(BRANCH_PREFIX)) return false;
  const branch = ref.slice(BRANCH_PREFIX.length);
  // in any case: a host that ignores case would take "Main" for main
  if (!isPlainBranchText(branch) || NEVER_PUSH_BRANCHES.includes(branch.toLowerCase())) return false;
  return patterns.some((pattern) => matchesPushPattern(pattern, branch));
}
