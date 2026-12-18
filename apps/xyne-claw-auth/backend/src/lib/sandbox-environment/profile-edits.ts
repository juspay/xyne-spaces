/**
 *
 * Human explanation of this file :
 *
 * a change of an existing sandbox profile that needs no new machine files, asked for by one org admin and approved by
 * another. It goes through the same queue as a new environment (requests.ts); this file says what such a change may be.
 *
 *   may change    the display name, the description, the two timeouts, the boot steps, the branches a sandbox may push
 *   may be added  repositories, after the ones the profile has, and a workspace when it has none
 *   never         everything else, with one answer: ask for a new environment. A built-in profile, and a row that
 *                 overrides one, changes only in code (repo-configs.ts)
 *
 *   editableProfile -> a profile as it can be changed now, or why it can't be
 *   editedConfig    -> the whole new config a request's changes give, made from the stored one
 *   editProblems    -> why this new config can't be asked for or approved: run when the request is sent and again when
 *                      it is approved, each time against the profile as it is then
 *   savedEdit       -> a queue row's change, or null for any other request
 *   editState       -> a waiting change against the profile as it is now: what would be approved, what was there
 *                      before, and whether the vault already has it
 *
 * A change starts from the config exactly as the vault keeps it, claw-auth's own member included, and names its hash
 * (`baseHash`): the vault refuses it when the profile changed since. The vault works out what changes by itself, with
 * the same rules (claw-encryption profile_edit.rs), and refuses what is not listed above; the checks here say it
 * earlier and in plain words, and check what it does not: the boot steps, the repository addresses, the template rule.
 *
 * A repository that is added is not on the environment's disk: a sandbox clones it when it starts.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { DEFAULT_REPO_CONFIGS, GitScopeError, isSharedSandboxProfileKey, repoAddressProblem, templateRuleProblem, type RepoConfigMap, type RepoSetupConfig } from "xyne-claw-shared";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import type { OrgTokenHashes, SandboxProfileEdit } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { addedRepos, isBroughtStep, profileChanges, type AddedRepo } from "xyne-claw-shared/sandbox-env/profile-changes";
import { gatewayOrgsOf } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { effectiveRepoConfigsFromRows, parseRepoSetupConfigForSave, parseStoredRepoSetupConfig, templateDiskRecordFromRows, withCleanAddresses } from "../sandbox-repo-configs.js";
import type { OrgProfiles, ProfileRow } from "../sandbox-profile-store.js";
import { splitApprovedConfig } from "./approved-record.js";
import type { SandboxEnvironmentPlatform } from "./platform.js";
import { FOLDER_PATTERN, SECRET_VALUE_PATTERNS, gatewayRepoProblems, isBranchName, resolveRepos, unstorableText } from "./settings.js";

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
  /** The whole map, by repo (host/path). null: left out again, so claw/* only. */
  pushBranches: z.record(z.string(), z.array(z.string())).nullable().optional(),
  addRepos: z
    .array(z.strictObject({ url: z.string().trim().min(1).max(512), branch: z.string().refine(isBranchName, "must be a branch name"), folder: z.string().regex(FOLDER_PATTERN, "must be letters, digits, '.', '_' or '-', and not start with a dot").optional() }))
    .max(MOST_REPOS)
    .optional(),
  workspaceId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/, "must be a workspace id").optional(),
});
export type ProfileChanges = z.infer<typeof profileChangesShape>;

export const needsNewEnvironment = (what: string): string => `${what} can't be changed on an existing profile; ask for a new environment instead`;
const ONLY_IN_CODE = "a built-in profile changes only in code (repo-configs.ts), by a reviewed change";
export const PROFILE_CHANGED = "the profile was changed after this was asked; reject this request and ask again from the profile as it is now";

/** SHA-256 of the canonical JSON of a config as the vault keeps it: what `baseHash` names. */
export const configHash = (config: unknown): string => createHash("sha256").update(canonicalJson(config), "utf8").digest("hex");
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

/**
 * A stored config as a change may leave it, with nothing changed yet: the addresses without a login an old one was
 * saved with, and no workspace in it (the row has that). The vault compares with exactly this (profile_edit.rs as_read).
 */
function unchanged(stored: Config): Record<string, unknown> {
  const { workspaceId: _row, ...config } = stored;
  return withCleanAddresses(config);
}

export interface EditableProfile {
  row: ProfileRow;
  /** Exactly as the vault keeps it. */
  stored: Config;
  /** As a run reads it. */
  config: RepoSetupConfig;
}

export function editableProfile(profiles: OrgProfiles, key: string): { ok: true; profile: EditableProfile } | { ok: false; problem: string } {
  const no = (problem: string) => ({ ok: false as const, problem });
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, key) || isSharedSandboxProfileKey(key)) return no(ONLY_IN_CODE);
  const row = profiles.rows.find((candidate) => candidate.key === key);
  if (!row) return no(`no sandbox profile "${key}"`);
  const stored = profiles.stored.get(key);
  if (row.invalid || !stored) return no("the vault says this profile's record no longer checks, so it can't be changed");
  const parsed = parseStoredRepoSetupConfig(row.config);
  if (!parsed.ok) return no(`the stored profile can't be read (${parsed.error}), so it can't be changed here`);
  return { ok: true, profile: { row, stored, config: parsed.config } };
}

/** The whole new config: the stored one with these changes. Throws GitScopeError for an address that is no repository's. */
export function editedConfig(stored: Config, changes: ProfileChanges): Record<string, unknown> {
  const config = unchanged(stored);
  for (const field of ["name", "description", "steps"] as const) if (changes[field] !== undefined) config[field] = changes[field];
  for (const field of ["sessionTimeoutMs", "idleTimeoutMs", "pushBranches"] as const) {
    if (changes[field] === null) delete config[field];
    else if (changes[field] !== undefined) config[field] = changes[field];
  }
  if (changes.addRepos && changes.addRepos.length > 0) {
    const added = resolveRepos({ repos: changes.addRepos }).map((repo) => ({ name: repo.folder, url: repo.url, defaultBranch: repo.branch, workDir: `/workspace/${repo.folder}` }));
    config["auxRepos"] = [...(Array.isArray(config["auxRepos"]) ? config["auxRepos"] : []), ...added];
  }
  return config;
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
    if (!gatewayGitHosts.includes(resolved.host)) at("url", `the git gateway doesn't serve ${resolved.host}, so no sandbox could clone it`);
    else for (const problem of gatewayRepoProblems(resolved, gatewayGitHosts)) at("url", problem);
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

/**
 * The template rule for the profile as it would be, and for every other one. A profile with no workspace is part of
 * what its template is on record with, so a change of it can take the template away from another profile.
 */
function templateProblems(profiles: OrgProfiles, row: ProfileRow, config: unknown, workspaceId: string | null): string[] {
  const { rows } = profiles;
  const { orgId } = row;
  const checked = parseRepoSetupConfigForSave(config, row.key, templateDiskRecordFromRows(orgId, rows, DEFAULT_REPO_CONFIGS, row.key), workspaceId === null);
  if (!checked.ok) return [checked.error];
  const refused = (record: RepoConfigMap, profile: RepoSetupConfig, key: string): boolean => {
    try {
      return templateRuleProblem(record, profile, key) !== null;
    } catch (err) {
      if (err instanceof GitScopeError) return true;
      throw err;
    }
  };
  const recordNow = templateDiskRecordFromRows(orgId, rows);
  const recordThen = templateDiskRecordFromRows(orgId, rows.map((other) => (other.key === row.key ? { ...other, config, workspaceId } : other)));
  const broken = Object.entries(effectiveRepoConfigsFromRows(orgId, rows))
    .filter(([key, profile]) => key !== row.key && !refused(recordNow, profile, key) && refused(recordThen, profile, key))
    .map(([key]) => key);
  return broken.length > 0 ? [`this change would stop ${broken.map((key) => `"${key}"`).join(", ")} from starting: it uses the same template, whose disk is on record with this profile's repositories`] : [];
}

/** Why `config` (and `workspaceId`) can't be this profile's change, each line naming its field. Never a value. */
export function editProblems(profiles: OrgProfiles, profile: EditableProfile, config: Config, workspaceId: string | undefined, platform: SandboxEnvironmentPlatform): string[] {
  const { row, stored } = profile;
  const before = unchanged(stored);
  const problems: string[] = [];
  const changes = profileChanges(before, config);
  if (workspaceId !== undefined && row.workspaceId !== null) problems.push(needsNewEnvironment("the workspace"));
  if (changes.length === 0 && workspaceId === undefined) problems.push("this changes nothing");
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
      case "pushBranches":
        // checked with the whole config, below: each repo must be the profile's, as it will be (parseRepoSetupConfigForSave)
        break;
      case "auxRepos": {
        const added = addedRepos(was, after);
        problems.push(...(added ? repoProblems(before, added, platform) : [needsNewEnvironment("a repository the profile has")]));
        break;
      }
      default:
        problems.push(needsNewEnvironment(`"${field}"`));
    }
    if (field === "steps" ? (listOf(after) ?? []).filter(isBroughtStep(was)).some(holdsSecret) : holdsSecret(after)) problems.push(`${field}: looks like it holds a secret; a profile is kept as plain text and shown to everyone who can see it`);
  }
  if (problems.length > 0) return problems;
  return templateProblems(profiles, row, splitApprovedConfig(config).config, workspaceId ?? row.workspaceId);
}

// ── In the queue ──

interface SavedEdit {
  baseHash: string;
  config: Record<string, unknown>;
  workspaceId?: string | undefined;
}
const SavedEdit = z.strictObject({ baseHash: z.string().regex(/^[0-9a-f]{64}$/), config: z.record(z.string(), z.unknown()), workspaceId: z.string().min(1).optional() });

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
  /** The profile as it is now, in the shape the change leaves it; null when there is nothing to compare with. */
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
    ...(saved.workspaceId === undefined ? {} : { workspaceId: saved.workspaceId }),
    requestedBy: request.requestedByUserId,
    ...(Object.keys(orgTokens).length > 0 ? { orgTokens } : {}),
  };
  const found = editableProfile(profiles, request.key);
  if (!found.ok) return { ...nothing, edit, problems: [found.problem] };
  const { row, stored } = found.profile;
  const now = { ...nothing, edit, workspaceId: row.workspaceId };
  if (same(stored, saved.config) && (saved.workspaceId === undefined || saved.workspaceId === row.workspaceId)) return { ...now, done: { approvedByUserId: row.updatedByUserId } };
  if (configHash(stored) !== saved.baseHash) return { ...now, problems: [PROFILE_CHANGED] };
  const before = unchanged(stored);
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
  const orgs = orgsOfRepos((addedRepos(before["auxRepos"], saved.config["auxRepos"]) ?? []).map((repo) => repo.url));
  const had = orgsOfRepos([before["repoUrl"], ...(listOf(before["auxRepos"]) ?? []).map((entry) => (entry as { url?: unknown } | null)?.url)]);
  return { ...now, before, problems: editProblems(profiles, found.profile, saved.config, saved.workspaceId, platform), orgs, newOrgs: orgs.filter((org) => !had.includes(org)) };
}
