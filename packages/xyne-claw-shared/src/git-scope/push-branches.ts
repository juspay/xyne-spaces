/**
 *
 * Human explanation of this file :
 *
 * DEFAULT_PUSH_BRANCHES -> what an "rw" entry with no branches on it means at the gateway: claw/*
 * NEVER_PUSH_BRANCHES   -> main and master: no sandbox pushes them, whatever its profile says
 * NEVER_PUSH_STARTS     -> release: no sandbox pushes a branch whose name starts with it, in any case (release-1,
 *                          Release/2.0, releases), whatever its profile says
 * matchesPushPattern    -> does one pattern cover one branch name
 * coversBranchAnyCase   -> the same, ignoring case: what main, master and a default branch are checked with
 * isPushBranchPattern   -> is this text a pattern a profile may carry ("dev", "fix/*"; never "*", "main" or "rel*")
 * mayPushRef            -> may a push touch this ref, given the repo's patterns
 *
 * Why this is required : "rw" says a sandbox may push to a repo, not where. A run that follows text from a
 * poisoned file or page could push to any branch the gateway's login can write, with nobody looking. So a
 * push may only touch the branches listed here; everything else, tags included, is refused.
 */

/** What a list entry without `push` means. The vault signs no `push`, so this is every "rw" repo's rule. */
export const DEFAULT_PUSH_BRANCHES: readonly string[] = Object.freeze(["claw/*"]);

/** Nobody can allow these, an admin included: a sandbox's work reaches them through a reviewed pull request only. */
export const NEVER_PUSH_BRANCHES: readonly string[] = Object.freeze(["main", "master"]);

/** The same for every branch whose name starts with one of these, in any case: "release", "release-1", "Release/2.0", "releases". */
export const NEVER_PUSH_STARTS: readonly string[] = Object.freeze(["release"]);

export const PUSH_BRANCH_PATTERN_HELP =
  'a branch name such as "dev", or a start followed by "*" such as "fix/*" (never "*" alone, and nothing that covers main, master or a branch whose name starts with "release")';

const MAX_PATTERN_LENGTH = 200;
const BRANCH_PREFIX = "refs/heads/";
const BRANCH_CHARS_RE = /^[A-Za-z0-9._/@+#=-]+$/;

/** At most this many patterns on one profile: the vault signs no list that is too large. */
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

/** Could this pattern reach a branch whose name starts with `start` (lower case), ignoring case ("Release-1", "rel*", "R*")? */
function coversStartAnyCase(pattern: string, start: string): boolean {
  const lower = pattern.toLowerCase();
  if (!lower.endsWith("*")) return lower.startsWith(start);
  // "x*" covers x followed by anything: some of those names start with `start` when x or `start` begins with the other
  const head = lower.slice(0, -1);
  return head.startsWith(start) || start.startsWith(head);
}

/**
 * A branch name without "refs/heads/", or the start of one followed by a single "*" at the very end
 * (which stands for one or more characters, "/" included). No other wildcard, and never "*" alone:
 * a sandbox is not given every branch of a repo. Nor one that covers main or master ("m*"), or a
 * branch whose name starts with release ("release-1", "rel*").
 */
export function isPushBranchPattern(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATTERN_LENGTH) return false;
  const start = value.endsWith("*") ? value.slice(0, -1) : value;
  // an empty start ("*" alone) is not branch text; "refs/heads/main" would silently match nothing
  if (!isPlainBranchText(start) || start.startsWith("refs/") || (!value.endsWith("*") && start.endsWith("/"))) return false;
  return !NEVER_PUSH_BRANCHES.some((branch) => coversBranchAnyCase(value, branch)) && !NEVER_PUSH_STARTS.some((s) => coversStartAnyCase(value, s));
}

/**
 * May a push create, move or delete `ref` (the full name, as git sends it)? Only a branch can be
 * allowed. `patterns` is the list entry's `push`; undefined means DEFAULT_PUSH_BRANCHES.
 */
export function mayPushRef(ref: string, patterns: readonly string[] = DEFAULT_PUSH_BRANCHES): boolean {
  if (!ref.startsWith(BRANCH_PREFIX)) return false;
  const branch = ref.slice(BRANCH_PREFIX.length);
  // in any case: a host that ignores case would take "Main" for main
  const lower = branch.toLowerCase();
  if (!isPlainBranchText(branch) || NEVER_PUSH_BRANCHES.includes(lower) || NEVER_PUSH_STARTS.some((start) => lower.startsWith(start))) return false;
  return patterns.some((pattern) => matchesPushPattern(pattern, branch));
}
