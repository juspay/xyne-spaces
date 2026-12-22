/**
 *
 * Human explanation of this file :
 *
 * gitScopeReposForProfile -> takes a profile and returns its repos (repoUrl + every auxRepos url)
 * gitScopePushEntriesForProfile -> the same repos, each with the branches a sandbox may push
 * isCanonicalGitScopeRepo -> is this string a repo written in the standard form?
 * isCanonicalGitScopeHost -> is this string a host written in the standard form?
 * GitScopeError           -> the error thrown when a list cannot be built or signed
 *
 * Why this is required : a profile can write one repo many ways
 *   git@github.com:juspay/xyne-spaces.git, https://github.com/juspay/xyne-spaces, ...
 * and git-gateway sees requests as /github.com/juspay/xyne-spaces.git. Writing every address
 * one standard way ("github.com/juspay/xyne-spaces") lets git-gateway compare by simple equality.
 */
import { normalizeRepoUrl, repoAddressShapeProblem } from "../tools/sandbox/repo-url.js";
import { coversBranchAnyCase, isPushBranchPattern, MAX_PUSH_PATTERNS, PUSH_BRANCH_PATTERN_HELP } from "./push-branches.js";

/** Thrown when a list cannot be built or signed. Never thrown for a bad token: verification returns a reason instead. */
export class GitScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitScopeError";
  }
}

export const GIT_SCOPE_MAX_REPO_LENGTH = 512;
const MAX_HOST_LENGTH = 253;

const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_RE = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
const SEGMENT_RE = /^[a-z0-9._~-]+$/;
const NOT_PRINTABLE_ASCII_RE = /[^\x21-\x7e]/;

/**
 * The host of a list entry: lower-case DNS labels, and already in the form
 * normalizeRepoUrl gives (so no leading "ssh." or "www.", no port).
 */
export function isCanonicalGitScopeHost(host: unknown): host is string {
  // a host must be lower-case dot-separated labels, not too long
  if (typeof host !== "string" || host.length === 0 || host.length > MAX_HOST_LENGTH || !HOST_RE.test(host)) return false;
  // and already in the form normalizeRepoUrl gives (no "ssh."/"www." in front, no port)
  return normalizeRepoUrl(`${host}/x/y`) === `${host}/x/y`;
}

/**
 * A list entry's `repo`: `host/segment/segment[/segment…]` that normalizeRepoUrl
 * returns unchanged. Requests are reduced to the same form, so an entry and a
 * request name the same repository exactly when the two strings are equal.
 */
export function isCanonicalGitScopeRepo(repo: unknown): repo is string {
  // must be a non-empty string of sane length
  if (typeof repo !== "string" || repo.length === 0 || repo.length > GIT_SCOPE_MAX_REPO_LENGTH) return false;
  // split "github.com/juspay/xyne-spaces" into host and path parts; need a good host and at least owner + repo
  const [host, ...segments] = repo.split("/");
  if (!isCanonicalGitScopeHost(host) || segments.length < 2) return false;
  // each path part: only a-z 0-9 . _ ~ - , and never "." or ".."
  for (const segment of segments) {
    if (!SEGMENT_RE.test(segment) || segment === "." || segment === "..") return false;
  }
  // finally: writing it in standard form again must not change it
  return normalizeRepoUrl(repo) === repo;
}

/** The part of a sandbox profile (RepoSetupConfig) that names its repositories. */
export interface GitScopeProfileRepos {
  /** Used only to name the profile in an error. */
  readonly slug?: string | undefined;
  readonly repoUrl?: string | undefined;
  /** The branch pull requests go to; `pushBranches` may not cover it. */
  readonly defaultBranch?: string | undefined;
  /** Branches a sandbox may push, by repo (canonical `host/path`, one of this profile's); a repo not named here = DEFAULT_PUSH_BRANCHES. */
  readonly pushBranches?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly auxRepos?: readonly { readonly name?: string | undefined; readonly url: string; readonly defaultBranch?: string | undefined }[] | undefined;
}

/**
 * The repositories of a profile: `repoUrl` plus every `auxRepos[].url`, each as
 * its canonical `host/path`, without repeats, sorted.
 *
 * Throws GitScopeError when an address cannot be reduced to a canonical entry:
 * a profile must not silently lose a repository. Also when an address is not
 * the plain address of one repository (a web page link, "%", "\", "." or ".."
 * in its path): such text is cut down to its first part here and can be read
 * as another repository elsewhere, so it is never signed. The error names the
 * field, never the address or anything else the profile's author wrote,
 * because an address can carry a credential and the text ends up in logs.
 */
export function gitScopeReposForProfile(config: GitScopeProfileRepos): string[] {
  return gitScopePushEntriesForProfile(config).map(({ repo }) => repo);
}

/**
 * gitScopeReposForProfile as "rw" list entries: each repo with the branches its profile lets a sandbox
 * push (`pushBranches`), or without `push` when the profile names none. Throws also when those are not
 * valid patterns, cover the repo's default branch, or are for a repo the profile doesn't have.
 */
export function gitScopePushEntriesForProfile(config: GitScopeProfileRepos, unnamed?: readonly string[]): { repo: string; access: "rw"; push?: string[] }[] {
  // name used only in error messages, e.g. 'profile "lotus"'
  const profile = typeof config.slug === "string" && config.slug ? `profile "${config.slug}"` : "profile";
  const defaults = defaultBranchesByRepo(config, profile);
  const push = pushBranchesByRepo(config.pushBranches, defaults, profile);
  return [...defaults.keys()].sort().map((repo) => {
    // a repo the profile names no branches for: `unnamed` (the conversation's prefix) when given
    const branches = push.get(repo) ?? (unnamed ? [...unnamed] : undefined);
    return { repo, access: "rw", ...(branches ? { push: branches } : {}) };
  });
}

/** The profile's `pushBranches`, checked. An error names the repo only once it is one of the profile's own. */
function pushBranchesByRepo(value: unknown, defaults: ReadonlyMap<string, ReadonlySet<string>>, profile: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  // null counts as absent, like the other optional fields
  if (value === undefined || value === null) return out;
  if (typeof value !== "object" || Array.isArray(value)) throw new GitScopeError(`${profile}: pushBranches must be { "<host>/<path>": [branches] }`);
  if (Object.values(value).reduce((n: number, branches) => n + (Array.isArray(branches) ? branches.length : 0), 0) > MAX_PUSH_PATTERNS) {
    throw new GitScopeError(`${profile}: pushBranches may list at most ${MAX_PUSH_PATTERNS} branches in all`);
  }
  for (const [repo, branches] of Object.entries(value) as [string, unknown][]) {
    const own = defaults.get(repo);
    if (!own) throw new GitScopeError(`${profile}: pushBranches names a repository this profile does not have (write it as host/path, such as github.com/acme/app)`);
    if (!Array.isArray(branches) || branches.length === 0 || !branches.every(isPushBranchPattern)) {
      throw new GitScopeError(`${profile}: pushBranches["${repo}"] must be one or more of: ${PUSH_BRANCH_PATTERN_HELP}`);
    }
    // main and master are refused by the pattern rule; this covers a repo whose default branch has another name
    if (branches.some((pattern) => [...own].some((branch) => coversBranchAnyCase(pattern, branch)))) {
      throw new GitScopeError(`${profile}: pushBranches["${repo}"] may not cover the repository's default branch`);
    }
    out.set(repo, [...new Set<string>(branches)].sort());
  }
  return out;
}

/** Every repo of the profile, canonical, with the default branches it is listed with. */
function defaultBranchesByRepo(config: GitScopeProfileRepos, profile: string): Map<string, Set<string>> {
  // a Map, so a repo listed twice ends up once
  const repos = new Map<string, Set<string>>();

  // add one address to the list, or throw if it cannot be written in standard form
  const add = (address: unknown, field: string, defaultBranch: unknown): void => {
    // Printable ASCII only: lower-casing turns a few other characters (the Kelvin sign) into ASCII letters.
    const usable = typeof address === "string" && !NOT_PRINTABLE_ASCII_RE.test(address.trim());
    // not the plain address of one repository: refuse before it is cut down to something else
    const shape = usable ? repoAddressShapeProblem(address) : null;
    if (shape !== null) throw new GitScopeError(`${profile}: ${field} ${shape}`);
    // write it the standard way, e.g. git@github.com:juspay/x.git -> github.com/juspay/x
    const repo = usable ? normalizeRepoUrl(address) : null;
    // could not read it as a repo address: fail the whole profile (we never sign a list missing a repo).
    // the error names the field, never the address, because an address can contain a password
    if (repo === null) {
      throw new GitScopeError(`${profile}: ${field} is not a repository address that can be reduced to host/path`);
    }
    // read it, but it has characters a list entry cannot carry
    if (!isCanonicalGitScopeRepo(repo)) {
      throw new GitScopeError(
        `${profile}: ${field} reduces to a form a git scope cannot carry (a lower-case host, then two or more path segments of a-z 0-9 . _ ~ -)`,
      );
    }
    const branches = repos.get(repo) ?? new Set<string>();
    if (typeof defaultBranch === "string" && defaultBranch) branches.add(defaultBranch);
    repos.set(repo, branches);
  };

  // the main repo, if the profile has one (no-repo profiles like "browser" have none or an empty string)
  const main: unknown = config.repoUrl;
  const noMainRepo = main === undefined || main === null || (typeof main === "string" && main.trim() === "");
  if (!noMainRepo) add(main, "repoUrl", config.defaultBranch);

  // then every extra repo
  const aux: unknown = config.auxRepos;
  if (aux !== undefined && aux !== null) {
    if (!Array.isArray(aux)) throw new GitScopeError(`${profile}: auxRepos is not a list`);
    aux.forEach((entry: unknown, index: number) => {
      const record = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      // named by its place in the list only: the entry's own name is text the profile's author chose
      add(record["url"], `auxRepos[${index}].url`, record["defaultBranch"]);
    });
  }

  return repos;
}
