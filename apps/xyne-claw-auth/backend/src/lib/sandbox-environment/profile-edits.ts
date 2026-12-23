/**
 *
 * Human explanation of this file :
 *
 * a change of an approved sandbox environment that needs no new machine files, asked for by one org admin and approved
 * by another. It goes through the same queue as a new environment (requests.ts); this file says what such a change may be.
 *
 *   may change    the display name, the description, the two timeouts, the boot steps; and for a repository the
 *                 profile has, its access (read only or read and write) and the branches its sandboxes may push there,
 *                 in the config's `repoAccess` (xyne-claw-shared sandbox-env/profile-changes.ts). A list is for read
 *                 and write only, and replaces claw/*; a switch to read only leaves no list behind
 *   may be added  repositories, after the ones the profile has, each read only or read and write as the person who asks
 *                 picked it (`access`, no default), and a read and write one with the branches its sandboxes may push
 *   never         everything else, with one answer: ask for a new environment. A built-in profile changes only in code
 *                 (repo-configs.ts)
 *
 *   editableProfile -> a profile as it can be changed now, or why it can't be
 *   editProblems    -> why this new config can't be asked for or approved: run when the request is sent and again when
 *                      it is approved, each time against the profile as it is then
 *   savedEdit       -> a queue row's change, or null for any other request
 *   editState       -> a waiting change against the profile as it is now: what would be approved, what was there
 *                      before, and whether the vault already has it
 *
 * A change starts from the config exactly as the vault keeps it, claw-auth's own member included, and names its hash
 * (`baseHash`): the vault refuses it when the profile changed since. The whole new config is made from it by the
 * browser of the person who asks, whose device signs it, and again here (claw-shared profile-changes.ts editedConfig). The vault works out what changes by itself, with
 * the same rules (claw-encryption profile_edit.rs), and refuses what is not listed above; the checks here say it
 * earlier and in plain words, and check what it does not: the boot steps, the repository addresses, the template rule.
 *
 * A repository that is added is not on the environment's disk: a sandbox clones it when it starts. So a boot step a
 * change brings may not install packages for it, nor for a repository the builder left off the disk (editOffDiskProblems),
 * as a new environment may not (settings.ts offDiskFindings). An environment approved with no pre-built disk has none to
 * leave a repository off: its install steps run in the sandbox after the clone, for any repository. Whether it has one is
 * in its record of the request (approvedWithDisk), which a change can't touch: the vault refuses one that does.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { DEFAULT_REPO_CONFIGS, GitScopeError, isCanonicalGitScopeRepo, isSharedSandboxProfileKey, pushListProblems, repoAddressProblem, type RepoSetupConfig } from "xyne-claw-shared";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import type { OrgTokenHashes, SandboxEnvApprovalRepo, SandboxProfileEdit } from "xyne-claw-shared/sandbox-env/passkey-actions";
import {
  addedRepos,
  environmentRepoList,
  isBroughtStep,
  profileChanges,
  REPO_ACCESS_FIELD,
  repoAccessOf,
  type AddedRepo,
  type EnvironmentRepoAccess,
} from "xyne-claw-shared/sandbox-env/profile-changes";
import { GITHUB_HOST } from "xyne-claw-shared/sandbox-env/org-tokens";
import { gatewayOrgsOf } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { approvedWithDisk } from "xyne-claw-shared/sandbox-env/environment-approval";
import { parseRepoSetupConfig, parseRepoSetupConfigForSave, templateDiskRecordFromRows } from "../sandbox-repo-configs.js";
import type { OrgProfiles, ProfileRow } from "../sandbox-profile-store.js";
import { splitApprovedConfig } from "./approved-record.js";
import type { SandboxEnvironmentPlatform } from "./platform.js";
import {
  FOLDER_PATTERN,
  REPO_ACCESS,
  SECRET_VALUE_PATTERNS,
  diskPlan,
  gatewayRepoProblems,
  installStepProblems,
  isBranchName,
  offDiskFolders,
  resolveRepos,
  unstorableText,
  type OffDiskProblem,
  type RepoVisibility,
  type ResolvedRepo,
} from "./settings.js";

type Config = Readonly<Record<string, unknown>>;

/** The most boot steps and repositories a change may leave a profile with, when it had fewer. */
const MOST_STEPS = 30;
const MOST_REPOS = 20;

const positiveMs = z.number().int().positive();
/**
 * A boot step a change brings: the fields the stored profiles have, and no other, so that the approver is shown all
 * of what runs. A step the profile already has stays as it is, whatever is in it.
 */
const editStepSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("install"), packages: z.array(z.string()), cmd: z.string().optional() }),
  z.strictObject({
    type: z.literal("services"),
    cmd: z.string().min(1),
    markerPath: z.string().optional(),
    healthCheck: z.strictObject({ cmd: z.string().min(1), successCondition: z.enum(["all-healthy", "all-up"]), intervalMs: positiveMs, timeoutMs: positiveMs }).optional(),
  }),
  z.strictObject({ type: z.literal("devserver"), name: z.string().min(1), cmd: z.string().min(1), cwd: z.string().min(1), markerPath: z.string().optional() }),
  z.strictObject({ type: z.literal("run"), label: z.string().min(1), cmd: z.string().min(1), cwd: z.string().optional(), timeoutMs: positiveMs.optional() }),
]);

/** What a request names: only what changes. Any other field is refused by name (requests.ts editBody). */
export const profileChangesShape = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(2000).optional(),
  /** null: left out again, so the platform's default counts. */
  sessionTimeoutMs: positiveMs.nullable().optional(),
  idleTimeoutMs: positiveMs.nullable().optional(),
  steps: z.array(z.looseObject({ type: z.string() })).optional(),
  addRepos: z
    .array(
      z.strictObject({
        url: z.string().trim().min(1).max(512),
        branch: z.string().refine(isBranchName, "must be a branch name"),
        folder: z.string().regex(FOLDER_PATTERN, "must be letters, digits, '.', '_' or '-', and not start with a dot").optional(),
        access: REPO_ACCESS,
        /** "rw" only: the branches its sandboxes may push, in place of claw/*. Its rules: editProblems. */
        push: z.array(z.string()).optional(),
      }),
    )
    .max(MOST_REPOS)
    .optional(),
  /** Repositories the profile has, each with the access and branches it is to have. Its rules: editProblems. */
  repoAccess: z
    .array(
      z.strictObject({
        repo: z.string().refine(isCanonicalGitScopeRepo, "must be a repository as the signed list names it, host/path (such as github.com/acme/app)"),
        access: REPO_ACCESS,
        push: z.array(z.string()).optional(),
      }),
    )
    .max(MOST_REPOS)
    .optional(),
});
export type ProfileChanges = z.infer<typeof profileChangesShape>;

export const needsNewEnvironment = (what: string): string => `${what} can't be changed on an existing profile; ask for a new environment instead`;
const ONLY_IN_CODE = "a built-in profile changes only in code (repo-configs.ts), by a reviewed change";
export const PROFILE_CHANGED = "the profile was changed after this was asked; reject this request and ask again from the profile as it is now";

/** SHA-256 of the canonical JSON of a config as the vault keeps it: what `baseHash` names. */
export const configHash = (config: unknown): string => createHash("sha256").update(canonicalJson(config), "utf8").digest("hex");
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

export interface EditableProfile {
  row: ProfileRow;
  /** The one workspace whose runs may use it. */
  workspaceId: string;
  /** Exactly as the vault keeps it. */
  stored: Config;
  /** As a run reads it. */
  config: RepoSetupConfig;
  /** The signed list its approval gave (the vault's settings): each repository's access and branches before any change. */
  approved: SandboxEnvApprovalRepo[];
}

export function editableProfile(profiles: OrgProfiles, key: string): { ok: true; profile: EditableProfile } | { ok: false; problem: string } {
  const no = (problem: string) => ({ ok: false as const, problem });
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, key) || isSharedSandboxProfileKey(key)) return no(ONLY_IN_CODE);
  const row = profiles.rows.find((candidate) => candidate.key === key);
  if (!row) return no(`no sandbox profile "${key}"`);
  const stored = profiles.stored.get(key);
  if (!stored || !row.workspaceId) return no("the vault says this profile's record no longer checks, so it can't be changed");
  const parsed = parseRepoSetupConfig(row.config);
  if (!parsed.ok) return no(`the stored profile can't be read (${parsed.error}), so it can't be changed here`);
  const approved = profiles.environments.find((environment) => environment.key === key)?.approvedRepos;
  if (!approved) return no("the vault says this profile's record no longer checks, so it can't be changed");
  return { ok: true, profile: { row, workspaceId: row.workspaceId, stored, config: parsed.config, approved } };
}

/** Each repository of a config with the access and branches its sandboxes get; null when an address or `repoAccess` doesn't read. */
export function repoListOf(config: Config, approved: readonly SandboxEnvApprovalRepo[]): EnvironmentRepoAccess[] | null {
  try {
    return environmentRepoList(config, approved);
  } catch (err) {
    if (err instanceof GitScopeError) return null;
    throw err;
  }
}

const sameAccess = (a: EnvironmentRepoAccess | undefined, b: EnvironmentRepoAccess | undefined): boolean => canonicalJson([a?.access ?? null, a?.push ?? []]) === canonicalJson([b?.access ?? null, b?.push ?? []]);

/**
 * Why a new `repoAccess` can't be this profile's, each line naming the repository (host/path, as on the signed list; no
 * address with a login). Each one it sets is a repository of the new config, its branches pass the git gateway's rules
 * (pushListProblems, with the repository's own branch), and each one it changes gets another access or other branches.
 */
function repoAccessProblems(before: Config, after: Config, approved: readonly SandboxEnvApprovalRepo[]): string[] {
  const field = REPO_ACCESS_FIELD;
  const [was, set] = [repoAccessOf(before[field]), repoAccessOf(after[field])];
  if (!set) return [`${field}: must name each repository as host/path, with its access ("r" or "rw") and, on "rw", its branches`];
  const [now, next] = [repoListOf(before, approved), repoListOf(after, approved)];
  if (!now || !next) return [`${field}: the profile's repositories don't read, so their access can't be changed`];
  const problems: string[] = [];
  for (const [repo, entry] of Object.entries(set)) {
    const listed = next.find((candidate) => candidate.repo === repo);
    if (!listed) {
      problems.push(`${field}.${repo}: is not a repository of this profile`);
      continue;
    }
    problems.push(...pushListProblems(entry.push, entry.access, listed.branch).map((problem) => `${field}.${repo}.${problem}`));
  }
  if (problems.length > 0) return problems;
  // a repository whose entry this change sets or drops gets another access or other branches than it has now
  const touched = [...new Set([...Object.keys(was ?? {}), ...Object.keys(set)])].filter((repo) => canonicalJson(was?.[repo] ?? null) !== canonicalJson(set[repo] ?? null));
  for (const repo of touched) {
    const listedNow = now.find((candidate) => candidate.repo === repo);
    if (listedNow && sameAccess(listedNow, next.find((candidate) => candidate.repo === repo))) problems.push(`${field}.${repo}: this is the access and the branches it has now`);
  }
  return problems;
}

const listOf = (value: unknown): unknown[] | null => (value === undefined || value === null ? [] : Array.isArray(value) ? value : null);

function stepProblems(before: unknown, after: unknown): string[] {
  const steps = Array.isArray(after) ? (after as unknown[]) : null;
  if (!steps) return ["steps: must be a list"];
  const had = listOf(before)?.length ?? 0;
  const brought = isBroughtStep(before);
  return [
    ...(steps.length > Math.max(MOST_STEPS, had) ? [`steps: at most ${MOST_STEPS}`] : []),
    ...steps.flatMap((step, index) => {
      if (!brought(step)) return [];
      const parsed = editStepSchema.safeParse(step);
      return parsed.success ? [] : parsed.error.issues.map((issue) => `steps.${[index, ...issue.path].join(".")}: ${issue.message}`);
    }),
  ];
}

function repoProblems(before: Config, added: readonly AddedRepo[], platform: SandboxEnvironmentPlatform): string[] {
  if (!platform.cluster) return ["addRepos: a repository can't be added until the platform's cluster values are filled in"];
  const { gatewayGitHosts } = platform.cluster;
  const kept = (listOf(before["auxRepos"]) ?? []) as Array<Record<string, unknown>>;
  const problems: string[] = kept.length + added.length + 1 > Math.max(MOST_REPOS, kept.length + 1) ? [`addRepos: at most ${MOST_REPOS} repositories on one profile`] : [];
  const scope = (url: unknown): string | null => {
    try {
      return typeof url === "string" ? (resolveRepos({ repos: [{ url, branch: "main" }] })[0]?.scopeRepo ?? null) : null;
    } catch (err) {
      if (err instanceof GitScopeError) return null;
      throw err;
    }
  };
  const repos = new Set([before["repoUrl"], ...kept.map((entry) => entry["url"])].flatMap((url) => scope(url) ?? []));
  const names = new Set(kept.map((entry) => entry["name"]));
  const folders = new Set([before, ...kept].map((entry) => String(entry["workDir"] ?? "").replace(/\/+$/, "")));
  added.forEach((repo, index) => {
    const at = (field: string, problem: string): void => void problems.push(`addRepos.${index}.${field}: ${problem}`);
    const address = repoAddressProblem(repo.url);
    if (address) return at("url", `${address}; write the repository's plain clone address`);
    let resolved: ReturnType<typeof resolveRepos>[number] | undefined;
    try {
      [resolved] = resolveRepos({ repos: [repo] });
    } catch (err) {
      if (!(err instanceof GitScopeError)) throw err;
    }
    if (!resolved) return at("url", "is not a repository address");
    for (const problem of gatewayRepoProblems(resolved, gatewayGitHosts)) at("url", problem);
    if (repos.has(resolved.scopeRepo)) at("url", "this repository is already on the profile");
    if (!FOLDER_PATTERN.test(repo.folder)) at("folder", "give this repository a folder name (letters, digits, '.', '_' or '-')");
    else if (repo.folder === "lost+found" || names.has(repo.folder) || folders.has(`/workspace/${repo.folder}`)) at("folder", "another repository of this profile has this name or folder");
    if (!isBranchName(repo.branch)) at("branch", "must be a branch name");
    repos.add(resolved.scopeRepo);
    names.add(repo.folder);
    folders.add(`/workspace/${repo.folder}`);
  });
  return problems;
}

const holdsSecret = (value: unknown): boolean => {
  if (typeof value === "string") return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
  return value !== null && typeof value === "object" && Object.values(value).some(holdsSecret);
};

/** Why `config` can't be this profile's change, each line naming its field. Never a value. */
export function editProblems(profiles: OrgProfiles, profile: EditableProfile, config: Config, platform: SandboxEnvironmentPlatform): string[] {
  const { row, stored } = profile;
  const problems: string[] = [];
  const changes = profileChanges(stored, config);
  if (changes.length === 0) problems.push("this changes nothing");
  for (const { field, before: was, after } of changes) {
    unstorableText(after, field, problems);
    switch (field) {
      case "name":
        if (typeof after !== "string" || !after.trim() || after.length > 80) problems.push("name: must be a text of at most 80 characters");
        break;
      case "description":
        if (typeof after !== "string" || after.length > 2000) problems.push("description: must be a text of at most 2000 characters");
        break;
      case "sessionTimeoutMs":
      case "idleTimeoutMs":
        if (after !== undefined && !positiveMs.safeParse(after).success) problems.push(`${field}: must be a whole number above 0, or left out`);
        break;
      case "steps":
        problems.push(...stepProblems(was, after));
        break;
      case "auxRepos": {
        const added = addedRepos(was, after);
        problems.push(...(added ? repoProblems(stored, added, platform) : [needsNewEnvironment("a repository the profile has")]));
        break;
      }
      case REPO_ACCESS_FIELD:
        problems.push(...repoAccessProblems(stored, config, profile.approved));
        break;
      default:
        problems.push(needsNewEnvironment(`"${field}"`));
    }
    if (field === "steps" ? (listOf(after) ?? []).filter(isBroughtStep(was)).some(holdsSecret) : holdsSecret(after)) problems.push(`${field}: looks like it holds a secret; a profile is kept as plain text and shown to everyone who can see it`);
  }
  if (problems.length > 0) return problems;
  // the whole profile as it would be saved, and the template rule: it still lists every repository its disk holds
  const checked = parseRepoSetupConfigForSave(splitApprovedConfig(config).config, row.key, templateDiskRecordFromRows(row.orgId, profiles.rows));
  return checked.ok ? [] : [checked.error];
}

// ── What is on the disk ──

/** A repository's folder under /workspace, from its workDir. */
const folderOf = (workDir: unknown): string => (typeof workDir === "string" ? workDir.replace(/^\/workspace\//, "").replace(/\/+$/, "") : "");

/** A config's repositories, each with its folder under /workspace. None when an address can't be listed: editProblems says why. */
function profileRepos(config: Config): ResolvedRepo[] {
  const entries = [config, ...((listOf(config["auxRepos"]) ?? []) as Array<Record<string, unknown> | null>)].flatMap((entry) => {
    const url = entry === config ? config["repoUrl"] : entry?.["url"];
    const branch = entry?.["defaultBranch"];
    return typeof url === "string" ? [{ url, branch: typeof branch === "string" ? branch : "", folder: folderOf(entry?.["workDir"]) }] : [];
  });
  try {
    return resolveRepos({ repos: entries });
  } catch (err) {
    if (err instanceof GitScopeError) return [];
    throw err;
  }
}

/** The new list's install steps with packages that a change brings, by index. */
function broughtInstalls(stored: Config, config: Config): Set<number> {
  const brought = isBroughtStep(stored["steps"]);
  const steps = listOf(config["steps"]) ?? [];
  return new Set(
    steps.flatMap((step, index) => {
      const packages = (step as { type?: unknown; packages?: unknown } | null)?.packages;
      return (step as { type?: unknown } | null)?.type === "install" && Array.isArray(packages) && packages.length > 0 && brought(step) ? [index] : [];
    }),
  );
}

/** The repositories the environment was approved with (ProfileRow.approvedConfig): the only ones its builder could put on the disk. */
function approvedRepos(profile: EditableProfile): ResolvedRepo[] {
  const approved = profile.row.approvedConfig;
  return approved !== null && typeof approved === "object" && !Array.isArray(approved) ? profileRepos(approved as Config) : [];
}

/**
 * What GitHub has to say before editOffDiskProblems can tell: the github.com repositories the environment was approved
 * with. Null when the change brings no install step with packages, the profile is not one this system made, or it has no
 * pre-built disk: nothing is checked then, and GitHub is not asked.
 */
export function editVisibilityAsks(profile: EditableProfile, config: Config): string[] | null {
  if (!profile.row.generated || !approvedWithDisk(profile.stored) || broughtInstalls(profile.stored, config).size === 0) return null;
  return approvedRepos(profile)
    .filter((repo) => repo.host === GITHUB_HOST)
    .map((repo) => repo.scopeRepo);
}

/**
 * Why a change's new install steps can't be: one installs packages in a repository that is not on the environment's
 * disk. The disk holds only the repositories the environment was approved with that are public on GitHub (settings.ts
 * diskPlan), never one added later. `visibility`: what GitHub says now of editVisibilityAsks' repositories. Steps the
 * profile has already are left as they are. None for a profile this system did not make (not generated): it has no
 * approved repositories (approvedConfig), so nothing is known of its disk. None for an environment approved with no
 * pre-built disk (approvedWithDisk): there is no disk to be off.
 */
export function editOffDiskProblems(profile: EditableProfile, config: Config, visibility: RepoVisibility): OffDiskProblem[] {
  if (!profile.row.generated || !approvedWithDisk(profile.stored)) return [];
  const brought = broughtInstalls(profile.stored, config);
  if (brought.size === 0) return [];
  const { onDisk, offDisk } = diskPlan(approvedRepos(profile), visibility);
  const on = new Set(onDisk.map((repo) => repo.folder));
  const off = offDiskFolders(offDisk);
  for (const repo of profileRepos(config)) {
    if (!on.has(repo.folder) && !off.has(repo.folder)) off.set(repo.folder, { why: "it was added to the profile after the environment was approved", unanswered: null });
  }
  return installStepProblems(listOf(config["steps"]) ?? [], folderOf(config["workDir"]), off, (index) => brought.has(index));
}

// ── In the queue ──

interface SavedEdit {
  baseHash: string;
  config: Record<string, unknown>;
}
const SavedEdit = z.strictObject({ baseHash: z.string().regex(/^[0-9a-f]{64}$/), config: z.record(z.string(), z.unknown()) });

/** What a change saves in the queue, under its profile's key. An environment's settings can't have this member. */
export const editFields = (edit: SavedEdit): { editProfile: SavedEdit } => ({ editProfile: edit });

/** Whether a queue row is a change of a profile: one whose saved change no longer reads is still one, and can only be rejected. */
export const isEditRequest = (row: { fields: unknown }): boolean => row.fields !== null && typeof row.fields === "object" && Object.hasOwn(row.fields, "editProfile");

function savedEdit(fields: unknown): SavedEdit | null {
  const parsed = SavedEdit.safeParse((fields as { editProfile?: unknown } | null)?.editProfile);
  return parsed.success ? parsed.data : null;
}

export interface EditState {
  /** Exactly what an approval sends the data plane; null when the saved change no longer reads. */
  edit: SandboxProfileEdit | null;
  /** The profile as it is now; null when there is nothing to compare with. */
  before: Record<string, unknown> | null;
  /** The profile's workspace now. */
  workspaceId: string | null;
  /** Why it can't be approved. */
  problems: string[];
  /** The vault already has this change (its approval was cut short after the data plane's); who approved it, as far as the row says. */
  done: { approvedByUserId: string | null } | null;
  /** The git orgs of the repositories it adds. */
  orgs: string[];
  /** The added orgs the profile has no repository of yet. */
  newOrgs: string[];
}

/** A waiting change, against the profile as the vault has it now. */
export function editState(profiles: OrgProfiles, request: { key: string; fields: unknown; requestedByUserId: string }, orgTokens: OrgTokenHashes, platform: SandboxEnvironmentPlatform): EditState {
  const saved = savedEdit(request.fields);
  const nothing: EditState = { edit: null, before: null, workspaceId: null, problems: [], done: null, orgs: [], newOrgs: [] };
  if (!saved) return { ...nothing, problems: ["this saved change no longer reads; reject it and ask again"] };
  const edit: SandboxProfileEdit = {
    key: request.key,
    baseHash: saved.baseHash,
    config: saved.config,
    requestedBy: request.requestedByUserId,
    ...(Object.keys(orgTokens).length > 0 ? { orgTokens } : {}),
  };
  const found = editableProfile(profiles, request.key);
  if (!found.ok) return { ...nothing, edit, problems: [found.problem] };
  const { row, workspaceId, stored } = found.profile;
  const now = { ...nothing, edit, workspaceId };
  if (same(stored, saved.config)) return { ...now, done: { approvedByUserId: row.updatedByUserId } };
  if (configHash(stored) !== saved.baseHash) return { ...now, problems: [PROFILE_CHANGED] };
  const orgsOfRepos = (urls: readonly unknown[]): string[] => [
    ...new Set(
      urls.flatMap((url) => {
        try {
          return typeof url === "string" ? gatewayOrgsOf([url]) : [];
        } catch (err) {
          if (err instanceof GitScopeError) return [];
          throw err;
        }
      }),
    ),
  ].sort();
  const orgs = orgsOfRepos((addedRepos(stored["auxRepos"], saved.config["auxRepos"]) ?? []).map((repo) => repo.url));
  const had = orgsOfRepos([stored["repoUrl"], ...(listOf(stored["auxRepos"]) ?? []).map((entry) => (entry as { url?: unknown } | null)?.url)]);
  return { ...now, before: { ...stored }, problems: editProblems(profiles, found.profile, saved.config, platform), orgs, newOrgs: orgs.filter((org) => !had.includes(org)) };
}
