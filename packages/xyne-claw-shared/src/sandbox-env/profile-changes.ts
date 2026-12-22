/**
 *
 * Human explanation of this file :
 *
 * what a change of a sandbox profile changes, field by field, worked out from the profile as it is and as it is to be.
 * claw-auth checks a request with it, and the dashboard shows the approver its answer: both from the same function, so
 * a field can't be changed and not be shown. Every field that differs is named, also one no request may change.
 *
 *   profileChanges  -> every field that differs
 *   isAllowedChange -> is this one a change a request may make, in a shape the screen shows all of? claw-auth refuses the
 *                      rest with more words (its profile-edits.ts); the browser refuses it before it asks for a passkey
 *   addedRepos      -> the repositories a change adds, or null when it touches one the profile has. Each added one is
 *                      exactly { name, url, defaultBranch, workDir, access }: its `access` is "r" (read only) or "rw"
 *                      (read and write), as the person who asks picked it, and that is what its sandboxes get (the vault's
 *                      sandbox_settings.rs environment_repos)
 *   isBroughtStep   -> is this boot step one the change brings?
 *   repoAccessOf    -> the config's `repoAccess`: what changes since the approval set for a repository's access and
 *                      branches, by repo (host/path, as on the signed list), each exactly { access } or { access, push }
 *   environmentRepoList -> each repository of an environment's profile with the access and branches its sandboxes get
 *   accessChanges   -> the repositories whose access or branches differ between two configs of one environment, each as
 *                      it is in both: what the approval screen shows of a change, worked out in the browser from the
 *                      stored config alone (its approval's record names what was approved)
 *   editedConfig    -> the whole new profile a person's changes give, put on the stored one. Their browser makes it and
 *                      their device signs it (asks.ts), and claw-auth makes the same again
 *
 * A repository's access and branches, in order, each one replacing the one before:
 *   approved     the environment's signed settings (`settings.repos[]`: access, and push when its request named branches)
 *   added        an `auxRepos` entry a change added: its `access`, no branches (claw/*)
 *   changed      `repoAccess[repo]`: what a change set for it, a repository the profile had or one it adds. An "rw" one
 *                with no `push` is pushed to claw/* only, so a switch to "r" leaves no list behind
 * The vault works the list out the same way (claw-encryption sandbox_settings.rs environment_repos) and signs it.
 *
 * Browser-safe: no Node imports.
 *
 * Rule used : two values are the same when their canonical JSON is (the order of keys says nothing; of a list, it does).
 */
import { pushListProblems } from "../git-scope/push-branches.js";
import { GitScopeError, gitScopeReposForProfile, isCanonicalGitScopeRepo } from "../git-scope/repos.js";
import { canonicalJson } from "../mcp/canonical-json.js";
import { APPROVED_RECORD_MEMBER, environmentListOf, resolveRepos, type EnvironmentRepo } from "./environment-approval.js";
import { SANDBOX_REPO_ACCESS, type SandboxEnvApprovalRepo } from "./passkey-actions.js";

export interface ProfileChange {
  field: string;
  /** undefined: the profile didn't have it. */
  before: unknown;
  /** undefined: the profile has it no more. */
  after: unknown;
}

export function profileChanges(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): ProfileChange[] {
  const own = (config: Readonly<Record<string, unknown>>, field: string): unknown => (Object.hasOwn(config, field) ? config[field] : undefined);
  const same = (a: unknown, b: unknown): boolean => (a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b));
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .map((field) => ({ field, before: own(before, field), after: own(after, field) }))
    .filter((change) => !same(change.before, change.after));
}

const listOf = (value: unknown): unknown[] | null => (value === undefined || value === null ? [] : Array.isArray(value) ? value : null);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

export interface AddedRepo {
  url: string;
  branch: string;
  folder: string;
  access: SandboxEnvApprovalRepo["access"];
}

const REPO_MEMBERS = ["access", "defaultBranch", "name", "url", "workDir"];

/** What a list of repositories adds to another one, or null: one that was there is gone or different, or an entry is not exactly a repository's. */
export function addedRepos(before: unknown, after: unknown): AddedRepo[] | null {
  const kept = listOf(before);
  const next = listOf(after);
  if (!kept || !next || kept.some((entry, index) => next[index] === undefined || canonicalJson(entry) !== canonicalJson(next[index]))) return null;
  const added: AddedRepo[] = [];
  for (const entry of next.slice(kept.length)) {
    if (!isRecord(entry) || Object.keys(entry).sort().join() !== REPO_MEMBERS.join()) return null;
    const { name, url, defaultBranch, workDir, access } = entry;
    if (typeof name !== "string" || typeof url !== "string" || typeof defaultBranch !== "string" || workDir !== `/workspace/${name}`) return null;
    if (!SANDBOX_REPO_ACCESS.some((known) => known === access)) return null;
    added.push({ url, branch: defaultBranch, folder: name, access: access as AddedRepo["access"] });
  }
  return added;
}

/** The steps a change brings: those of the new list that the profile doesn't have exactly so. */
export function isBroughtStep(before: unknown): (step: unknown) => boolean {
  const known = new Set((listOf(before) ?? []).map((step) => canonicalJson(step)));
  return (step) => !known.has(canonicalJson(step));
}

const positive = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0;

export function isAllowedChange({ field, before, after }: ProfileChange): boolean {
  switch (field) {
    case "name":
      return typeof after === "string" && after.trim() !== "";
    case "description":
      return typeof after === "string";
    case "sessionTimeoutMs":
    case "idleTimeoutMs":
      return after === undefined || positive(after);
    case "steps":
      return Array.isArray(after) && after.every((step) => isRecord(step) && typeof step["type"] === "string");
    case "auxRepos":
      return addedRepos(before, after) !== null;
    case REPO_ACCESS_FIELD: {
      const set = repoAccessOf(after);
      return set !== null && Object.values(set).every(({ access, push }) => pushListProblems(push, access).length === 0);
    }
    default:
      return false;
  }
}

/** The config member in which a change sets a repository's access and branches. */
export const REPO_ACCESS_FIELD = "repoAccess";

/** What a change sets for one repository: its access, and on "rw" the branches its sandboxes may push (none: claw/*). */
export interface RepoAccess {
  access: SandboxEnvApprovalRepo["access"];
  push?: string[];
}

const isAccess = (value: unknown): value is SandboxEnvApprovalRepo["access"] => SANDBOX_REPO_ACCESS.some((known) => known === value);

/**
 * A config's `repoAccess`, or null when it isn't exactly a map of repositories (each host/path, as on the signed list) to
 * { access } or { access, push }, `push` a list of one or more texts. Left out (or null): none set. What the texts must be
 * is pushListProblems's.
 */
export function repoAccessOf(value: unknown): Record<string, RepoAccess> | null {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return null;
  const out: Record<string, RepoAccess> = {};
  for (const [repo, entry] of Object.entries(value)) {
    if (!isCanonicalGitScopeRepo(repo) || !isRecord(entry) || !isAccess(entry["access"])) return null;
    const members = Object.keys(entry).sort().join();
    const push = entry["push"];
    if (members === "access") out[repo] = { access: entry["access"] };
    else if (members === "access,push" && Array.isArray(push) && push.length > 0 && push.every((pattern) => typeof pattern === "string")) out[repo] = { access: entry["access"], push: [...(push as string[])] };
    else return null;
  }
  return out;
}

/** One repository of an environment's profile, as its sandboxes get it. */
export interface EnvironmentRepoAccess {
  /** Its place on the signed list, host/path. */
  repo: string;
  url: string;
  branch: string;
  folder: string;
  /** null: neither the approval, its entry nor a change gives it one, so the vault gives the profile no list. */
  access: SandboxEnvApprovalRepo["access"] | null;
  /** "rw" only: the branches its sandboxes may push. Left out: claw/*. */
  push?: string[];
  /** Where its access comes from (the top of this file). */
  from: "approved" | "added" | "changed" | null;
}

/**
 * Each repository of an environment's profile, the main one first, then the others in their order, with the access and
 * branches its sandboxes get. `approved`: the environment's signed settings' list (environmentListOf). Throws
 * GitScopeError when an address is no repository's, or `repoAccess` doesn't read.
 */
export function environmentRepoList(config: Readonly<Record<string, unknown>>, approved: readonly SandboxEnvApprovalRepo[]): EnvironmentRepoAccess[] {
  const changed = repoAccessOf(config[REPO_ACCESS_FIELD]);
  if (!changed) throw new GitScopeError(`${REPO_ACCESS_FIELD} is not exactly { "<host>/<path>": { access, push? } }`);
  const folderOf = (workDir: unknown): string => (typeof workDir === "string" ? (workDir.replace(/\/+$/, "").split("/").pop() ?? "") : "");
  const entries: Array<{ url: unknown; branch: unknown; workDir: unknown; access?: unknown }> = [
    ...(typeof config["repoUrl"] === "string" && config["repoUrl"].trim() ? [{ url: config["repoUrl"], branch: config["defaultBranch"], workDir: config["workDir"] }] : []),
    ...((listOf(config["auxRepos"]) ?? []) as unknown[]).map((entry) => {
      const record = isRecord(entry) ? entry : {};
      return { url: record["url"], branch: record["defaultBranch"], workDir: record["workDir"], access: record["access"] };
    }),
  ];
  const seen = new Set<string>();
  return entries.flatMap(({ url, branch, workDir, access }): EnvironmentRepoAccess[] => {
    const [repo] = gitScopeReposForProfile({ repoUrl: typeof url === "string" ? url : "" });
    if (!repo) throw new GitScopeError("a repository address is empty");
    if (seen.has(repo)) return [];
    seen.add(repo);
    const at = { repo, url: String(url), branch: typeof branch === "string" ? branch : "", folder: folderOf(workDir) };
    const fromApproval = approved.find((entry) => entry.repo === repo);
    const set = changed[repo];
    const given: (RepoAccess & { from: EnvironmentRepoAccess["from"] }) | null = set
      ? { ...set, from: "changed" }
      : fromApproval
        ? { access: fromApproval.access, ...(fromApproval.push ? { push: [...fromApproval.push] } : {}), from: "approved" }
        : isAccess(access)
          ? { access, from: "added" }
          : null;
    if (!given) return [{ ...at, access: null, from: null }];
    const { access: got, push, from } = given;
    return [{ ...at, access: got, ...(got === "rw" && push && push.length > 0 ? { push } : {}), from }];
  });
}

/** What a person may change of a profile. Left out: as it is. */
export interface AskedProfileChanges {
  name?: string | undefined;
  description?: string | undefined;
  /** null: left out again, so the platform's default counts. */
  sessionTimeoutMs?: number | null | undefined;
  idleTimeoutMs?: number | null | undefined;
  steps?: readonly unknown[] | undefined;
  /** Each with its access, and on "rw" the branches its sandboxes may push (none: claw/*). */
  addRepos?: readonly EnvironmentRepo[] | undefined;
  /** Repositories the profile has (host/path), each with the access and branches it is to have: a switch, or a new list. */
  repoAccess?: ReadonlyArray<{ repo: string } & { access: RepoAccess["access"]; push?: readonly string[] | undefined }> | undefined;
}

/** What a change sets for a repository: an empty list is the default, claw/*, so it is left out. */
const accessSet = (access: RepoAccess["access"], push: readonly string[] | undefined): RepoAccess => ({ access, ...(push && push.length > 0 ? { push: [...push] } : {}) });

/** The whole new profile: the stored one with these changes. Throws GitScopeError for an address that is no repository's. */
export function editedConfig(stored: Readonly<Record<string, unknown>>, changes: AskedProfileChanges): Record<string, unknown> {
  const config: Record<string, unknown> = { ...stored };
  for (const field of ["name", "description", "steps"] as const) if (changes[field] !== undefined) config[field] = changes[field];
  for (const field of ["sessionTimeoutMs", "idleTimeoutMs"] as const) {
    if (changes[field] === null) delete config[field];
    else if (changes[field] !== undefined) config[field] = changes[field];
  }
  const set: Record<string, RepoAccess> = {};
  if (changes.addRepos && changes.addRepos.length > 0) {
    const { addRepos } = changes;
    const resolved = resolveRepos({ repos: addRepos });
    const added = resolved.map((repo, index) => ({ name: repo.folder, url: repo.url, defaultBranch: repo.branch, workDir: `/workspace/${repo.folder}`, access: addRepos[index]!.access }));
    config["auxRepos"] = [...(Array.isArray(config["auxRepos"]) ? config["auxRepos"] : []), ...added];
    // an added repository's branches are set as a change sets them: its entry has only its access
    resolved.forEach((repo, index) => {
      const { access, push } = addRepos[index]!;
      if (push && push.length > 0) set[repo.scopeRepo] = accessSet(access, push);
    });
  }
  for (const { repo, access, push } of changes.repoAccess ?? []) set[repo] = accessSet(access, push);
  if (Object.keys(set).length > 0) {
    const kept = repoAccessOf(stored[REPO_ACCESS_FIELD]);
    if (!kept) throw new GitScopeError(`${REPO_ACCESS_FIELD} of the stored profile is not exactly { "<host>/<path>": { access, push? } }`);
    config[REPO_ACCESS_FIELD] = { ...kept, ...set };
  }
  return config;
}

/**
 * The signed list an environment was approved with, from its stored config alone: its approval's record keeps the
 * request's fields (environment-approval.ts environmentListOf). Throws when the record is not there or doesn't read.
 */
export function approvedListOf(stored: Readonly<Record<string, unknown>>): SandboxEnvApprovalRepo[] {
  const record = stored[APPROVED_RECORD_MEMBER];
  if (!isRecord(record) || !isRecord(record["fields"])) throw new GitScopeError("the profile has no record of what was approved");
  return environmentListOf(record["fields"]);
}

/** One repository whose access or branches a change changes. undefined: the profile does not have it on that side. */
export interface AccessChange {
  repo: string;
  before: EnvironmentRepoAccess | undefined;
  after: EnvironmentRepoAccess | undefined;
}

/**
 * The repositories whose access or branches differ between `before` and `after`, two configs of one environment: one an
 * added repository brings counts when it can push (its access "rw"). Throws as environmentRepoList and approvedListOf do.
 */
export function accessChanges(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): AccessChange[] {
  const approved = approvedListOf(before);
  const [was, next] = [environmentRepoList(before, approved), environmentRepoList(after, approved)];
  const shape = (entry: EnvironmentRepoAccess | undefined): string => canonicalJson(entry ? [entry.access, entry.push ?? []] : null);
  return [...new Set([...was, ...next].map((entry) => entry.repo))].flatMap((repo) => {
    const [then, now] = [was.find((entry) => entry.repo === repo), next.find((entry) => entry.repo === repo)];
    if (shape(then) === shape(now)) return [];
    // an added read only repository is shown with the other added ones, and pushes nothing
    if (!then && now?.access === "r") return [];
    return [{ repo, before: then, after: now }];
  });
}
