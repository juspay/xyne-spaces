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
 *   editedConfig    -> the whole new profile a person's changes give, put on the stored one. Their browser makes it and
 *                      their device signs it (asks.ts), and claw-auth makes the same again
 *
 * Browser-safe: no Node imports.
 *
 * Rule used : two values are the same when their canonical JSON is (the order of keys says nothing; of a list, it does).
 */
import { canonicalJson } from "../mcp/canonical-json.js";
import { resolveRepos, type EnvironmentRepo } from "./environment-approval.js";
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
    default:
      return false;
  }
}

/** What a person may change of a profile. Left out: as it is. */
export interface AskedProfileChanges {
  name?: string | undefined;
  description?: string | undefined;
  /** null: left out again, so the platform's default counts. */
  sessionTimeoutMs?: number | null | undefined;
  idleTimeoutMs?: number | null | undefined;
  steps?: readonly unknown[] | undefined;
  addRepos?: readonly EnvironmentRepo[] | undefined;
}

/** The whole new profile: the stored one with these changes. Throws GitScopeError for an address that is no repository's. */
export function editedConfig(stored: Readonly<Record<string, unknown>>, changes: AskedProfileChanges): Record<string, unknown> {
  const config: Record<string, unknown> = { ...stored };
  for (const field of ["name", "description", "steps"] as const) if (changes[field] !== undefined) config[field] = changes[field];
  for (const field of ["sessionTimeoutMs", "idleTimeoutMs"] as const) {
    if (changes[field] === null) delete config[field];
    else if (changes[field] !== undefined) config[field] = changes[field];
  }
  if (changes.addRepos && changes.addRepos.length > 0) {
    const { addRepos } = changes;
    const added = resolveRepos({ repos: addRepos }).map((repo, index) => ({ name: repo.folder, url: repo.url, defaultBranch: repo.branch, workDir: `/workspace/${repo.folder}`, access: addRepos[index]!.access }));
    config["auxRepos"] = [...(Array.isArray(config["auxRepos"]) ? config["auxRepos"] : []), ...added];
  }
  return config;
}
