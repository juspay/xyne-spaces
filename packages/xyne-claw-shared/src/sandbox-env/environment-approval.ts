/**
 *
 * Human explanation of this file :
 *
 * what approving a request for a new sandbox environment approves, all of it, worked out from the request's own fields
 * and its files in ONE place. claw-auth prepares an approval with it. The browser works it out again, from what the
 * screen shows, and asks for the admin's passkey only when the two are equal. So nothing can be in an approval that the
 * screen did not show: not in its settings, not in the profile its runs read, and no member nobody knows.
 *
 *   environmentFieldProblems -> why a request's saved fields are not exactly the ones a request has
 *   environmentRequest       -> its settings and its profile, made from the fields alone: what the person who asks signs
 *                               (asks.ts)
 *   environmentApproval      -> the whole approval (passkey-actions.ts SandboxEnvApproval): the same, and the files
 *   environmentProfile       -> the profile its runs read, made from the fields alone
 *   resolveRepos             -> the repositories, each with its folder and its place on the signed list
 *
 *   from the fields     every member of `settings` and of `config`: repositories, folders, template, steps, ports, timeouts.
 *                       What a sandbox may do with each repository is the request's own `access` of it, "r" (read only:
 *                       fetch) or "rw" (read and write: fetch and push), on the signed list as `settings.repos[].access`.
 *                       It has no default: a request without it is not one. An "rw" one may name the branches its
 *                       sandboxes may push (`push`, git-scope/push-branches.ts pushListProblems): they replace claw/*,
 *                       on the signed list as `settings.repos[].push`; none named, or an empty list, leaves it out
 *   from the files      their paths, sizes and checksums. Their text is the one thing no browser can work out (it has the
 *                       platform's values in it): the screen shows all of it, and it is compared letter by letter
 *
 * The rules for what a person may type are claw-auth's (its sandbox-environment/settings.ts, with the platform's lists).
 * Here is only the shape, so that a field the screen has no place for is refused and not passed over.
 *
 * Browser-safe: no Node imports.
 */
import { pushListProblems } from "../git-scope/push-branches.js";
import { GitScopeError, gitScopeReposForProfile } from "../git-scope/repos.js";
import { holdsHiddenCharacter } from "./hidden-characters.js";
import { isOrgTokenBoxHash } from "./org-tokens.js";
import {
  SANDBOX_NETWORKS,
  SANDBOX_REPO_ACCESS,
  type OrgTokenHashes,
  type SandboxEnvApproval,
  type SandboxEnvApprovalRepo,
  type SandboxEnvApprovalSettings,
} from "./passkey-actions.js";
import { isGatewayOrg } from "./repo-orgs.js";

/** Lowercase letters, digits and dashes; starts with a letter. Short enough that every name derived from it fits a Kubernetes name. */
export const ENVIRONMENT_NAME_PATTERN = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
/**
 * A branch name: letters, digits, '.', '_', '/' and '-', starting with a letter or a digit, no "..", no "//", not ending
 * in '.' or '/', at most 200 characters. So every branch it takes is one a sandbox's claim can use (isSafeGitRef,
 * git-scope-signer.ts, checks a setup's default branch with the same rules).
 */
export const BRANCH_PATTERN = /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,198}[A-Za-z0-9_-])?$/;
export const FOLDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const PORT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
export const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** An id of the platform's lists: an image, a disk size, a CPU and memory size. */
const LISTED_PATTERN = /^[A-Za-z0-9._-]+$/;

/** The member of a generated environment's `config` that is claw-auth's, not the profile's (its approved-record.ts). */
export const APPROVED_RECORD_MEMBER = "approvedRequest";

export interface EnvironmentRepo {
  url: string;
  branch: string;
  /** Folder on the disk; when left out, the repository's own name. */
  folder?: string | undefined;
  /** "r": a sandbox only fetches it. "rw": it also pushes, to the branches it may push. Always given: no default. */
  access: SandboxEnvApprovalRepo["access"];
  /** "rw" only: the branches its sandboxes may push, in place of claw/*. Left out or empty: claw/*. */
  push?: string[] | undefined;
}

export type EnvironmentStep =
  | { type: "install"; packages: string[]; cmd?: string | undefined }
  | { type: "services"; cmd: string }
  | { type: "devserver"; name: string; cmd: string; cwd: string }
  | { type: "run"; label: string; cmd: string; cwd?: string | undefined };

/** A request's fields as they are saved: the form's, and the orgs whose first git token came with it. */
export interface EnvironmentFields {
  name: string;
  displayName: string;
  description: string;
  workspaceId: string;
  repos: EnvironmentRepo[];
  steps: EnvironmentStep[];
  ports: Record<string, number>;
  sessionTimeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
  extraBuildCommands?: string | undefined;
  image: string;
  /**
   * true: a builder makes a disk with the request's public GitHub repositories on it, and each sandbox starts from its
   * snapshot. Left out (or false): no disk, no builder; each sandbox clones every repository when it starts. Not on the
   * signed settings: it is in the profile's record of the request (APPROVED_RECORD_MEMBER), which no change touches.
   */
  prebuildDisk?: boolean | undefined;
  /** Only with prebuildDisk: the size of the disk. */
  diskSize?: string | undefined;
  resources: string;
  warmCount: number;
  env: Array<{ name: string; value: string }>;
  network: (typeof SANDBOX_NETWORKS)[number];
  orgTokens?: OrgTokenHashes | undefined;
}

/** The profile a run of the environment reads. */
export interface EnvironmentProfile {
  slug: string;
  name: string;
  description: string;
  repoUrl: string;
  defaultBranch: string;
  cloneDepth: number;
  workDir: string;
  template: string;
  sessionTimeoutMs?: number;
  idleTimeoutMs?: number;
  steps: EnvironmentStep[];
  ports?: Record<string, number>;
  auxRepos?: Array<{ name: string; url: string; defaultBranch: string; workDir: string }>;
}

type Check = (value: unknown) => boolean;
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const text: Check = (value) => typeof value === "string";
const someText: Check = (value) => typeof value === "string" && value.length > 0;
const like = (pattern: RegExp): Check => (value) => typeof value === "string" && pattern.test(value);
const whole = (least: number): Check => (value) => Number.isSafeInteger(value) && (value as number) >= least;
const list = (item: Check): Check => (value) => Array.isArray(value) && value.every(item);
/** An object with exactly these members: one that is missing, one nobody knows, or one of another shape is refused. */
const exactly = (required: Readonly<Record<string, Check>>, optional: Readonly<Record<string, Check>> = {}): Check => (value) =>
  isRecord(value) &&
  Object.keys(required).every((name) => Object.hasOwn(value, name)) &&
  Object.entries(value).every(([name, inner]) => (Object.hasOwn(required, name) ? required[name]!(inner) : Object.hasOwn(optional, name) && optional[name]!(inner)));

const STEPS: Readonly<Record<string, Check>> = {
  install: exactly({ type: text, packages: list(text) }, { cmd: text }),
  services: exactly({ type: text, cmd: someText }),
  devserver: exactly({ type: text, name: someText, cmd: someText, cwd: someText }),
  run: exactly({ type: text, label: someText, cmd: someText }, { cwd: text }),
};
const step: Check = (value) => isRecord(value) && typeof value["type"] === "string" && Object.hasOwn(STEPS, value["type"]) && STEPS[value["type"]]!(value);

const REQUIRED: Readonly<Record<string, Check>> = {
  name: like(ENVIRONMENT_NAME_PATTERN),
  displayName: (value) => typeof value === "string" && value.trim() === value && value !== "",
  description: text,
  workspaceId: like(WORKSPACE_ID_PATTERN),
  repos: (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    list(exactly({ url: someText, branch: like(BRANCH_PATTERN), access: (access) => (SANDBOX_REPO_ACCESS as readonly unknown[]).includes(access) }, { folder: like(FOLDER_PATTERN), push: list(text) }))(value) &&
    // a list of branches only where its sandboxes push at all, each a pattern the git gateway takes, none twice
    value.every((repo: { push?: unknown; access: unknown; branch: string }) => pushListProblems(repo.push, repo.access, repo.branch).length === 0),
  steps: list(step),
  ports: (value) => isRecord(value) && Object.entries(value).every(([name, port]) => PORT_NAME_PATTERN.test(name) && whole(1)(port)),
  image: like(LISTED_PATTERN),
  resources: like(LISTED_PATTERN),
  warmCount: whole(0),
  env: list(exactly({ name: like(ENV_NAME_PATTERN), value: text })),
  network: (value) => (SANDBOX_NETWORKS as readonly unknown[]).includes(value),
};
const OPTIONAL: Readonly<Record<string, Check>> = {
  sessionTimeoutMs: whole(1),
  idleTimeoutMs: whole(1),
  extraBuildCommands: text,
  prebuildDisk: (value) => typeof value === "boolean",
  diskSize: like(LISTED_PATTERN),
  orgTokens: (value) => isRecord(value) && Object.keys(value).length > 0 && Object.entries(value).every(([org, hash]) => isGatewayOrg(org) && isOrgTokenBoxHash(hash)),
};

/** Whether a request's fields ask for a pre-built disk: only `prebuildDisk: true` does; left out is no disk. */
export const prebuildsDisk = (fields: { readonly prebuildDisk?: unknown } | null | undefined): boolean => fields?.prebuildDisk === true;

/**
 * Whether an approved environment has a pre-built disk, from its config as the vault keeps it: its record of the request
 * (APPROVED_RECORD_MEMBER), which no change of the profile can touch. No record: no disk.
 */
export function approvedWithDisk(config: unknown): boolean {
  const record = isRecord(config) ? config[APPROVED_RECORD_MEMBER] : undefined;
  return isRecord(record) && isRecord(record["fields"]) && prebuildsDisk(record["fields"]);
}

/** Every field a saved request has or may have. */
export const ENVIRONMENT_FIELDS: readonly string[] = [...Object.keys(REQUIRED), ...Object.keys(OPTIONAL)];

/** Why these are not a request's fields, each line naming one; empty when they are. Never repeats a value. */
export function environmentFieldProblems(fields: unknown): string[] {
  if (!isRecord(fields)) return ["the request's settings are missing"];
  return [
    ...Object.keys(REQUIRED).flatMap((name) => (Object.hasOwn(fields, name) ? [] : [`${name}: is missing`])),
    ...Object.entries(fields).flatMap(([name, value]) => {
      const check = Object.hasOwn(REQUIRED, name) ? REQUIRED[name] : Object.hasOwn(OPTIONAL, name) ? OPTIONAL[name] : undefined;
      if (!check) return [`${name}: is not a setting of a request`];
      if (!check(value)) return [`${name}: is not what a request has there`];
      return holdsHiddenCharacter(value) ? [`${name}: holds a hidden character`] : [];
    }),
  ];
}

export interface ResolvedRepo {
  url: string;
  branch: string;
  folder: string;
  /** host/path, as it stands on the signed list. */
  scopeRepo: string;
  host: string;
  path: string;
}

/** The repositories of a request, each with its folder and its place on the signed list. Throws GitScopeError for an address that cannot be listed. */
export function resolveRepos(settings: { readonly repos: ReadonlyArray<Omit<EnvironmentRepo, "access">> }): ResolvedRepo[] {
  return settings.repos.map((repo) => {
    const [scopeRepo] = gitScopeReposForProfile({ repoUrl: repo.url });
    if (!scopeRepo) throw new GitScopeError("a repository address is empty");
    const slash = scopeRepo.indexOf("/");
    const path = scopeRepo.slice(slash + 1);
    return { url: repo.url, branch: repo.branch, folder: repo.folder ?? path.slice(path.lastIndexOf("/") + 1), scopeRepo, host: scopeRepo.slice(0, slash), path };
  });
}

/** The template of a generated sandbox environment. Derived from its name, never typed: the one tie between the two. */
export const environmentTemplate = (name: string): string => `${name}-workspace-template`;

/**
 * The profile a run reads, written from a request's fields. Its template is the environment's own, derived from its
 * name: this is the one place the two are tied together.
 */
export function environmentProfile(fields: EnvironmentFields): EnvironmentProfile {
  const [main, ...aux] = resolveRepos(fields);
  if (!main) throw new GitScopeError("an environment needs at least one repository");
  return {
    slug: `sandbox-${fields.name}-setup`,
    name: fields.displayName,
    description: fields.description,
    repoUrl: main.url,
    defaultBranch: main.branch,
    cloneDepth: 1,
    workDir: `/workspace/${main.folder}`,
    template: environmentTemplate(fields.name),
    ...(fields.sessionTimeoutMs !== undefined ? { sessionTimeoutMs: fields.sessionTimeoutMs } : {}),
    ...(fields.idleTimeoutMs !== undefined ? { idleTimeoutMs: fields.idleTimeoutMs } : {}),
    steps: fields.steps,
    ...(Object.keys(fields.ports).length > 0 ? { ports: fields.ports } : {}),
    ...(aux.length > 0 ? { auxRepos: aux.map((repo) => ({ name: repo.folder, url: repo.url, defaultBranch: repo.branch, workDir: `/workspace/${repo.folder}` })) } : {}),
  };
}

/** What an approval can't be made of: fields or files that are not a request's. */
export class ApprovalShapeError extends Error {}

/** A repository's place on the signed list, as a request gives it: its access, and its branches when it names some. */
const listEntry = (repo: string, { access, push }: Pick<EnvironmentRepo, "access" | "push">): SandboxEnvApprovalRepo => ({
  repo,
  access,
  ...(access === "rw" && push && push.length > 0 ? { push: [...push] } : {}),
});

/**
 * The signed list of a request: each of its repositories once, in the list's order, with the access the request gives it
 * and the branches it names for it. Throws ApprovalShapeError when one repository is given twice with two accesses or two
 * lists, and GitScopeError for an address that cannot be listed.
 */
function listedRepos(fields: EnvironmentFields, profile: EnvironmentProfile): SandboxEnvApprovalRepo[] {
  const given = new Map<string, SandboxEnvApprovalRepo>();
  resolveRepos(fields).forEach(({ scopeRepo }, index) => {
    const entry = listEntry(scopeRepo, fields.repos[index]!);
    const before = given.get(scopeRepo);
    if (before && before.access !== entry.access) throw new ApprovalShapeError("repos: one repository is given twice, read only and read and write");
    if (before && JSON.stringify(before.push ?? []) !== JSON.stringify(entry.push ?? [])) throw new ApprovalShapeError("repos: one repository is given twice, with two lists of branches");
    given.set(scopeRepo, entry);
  });
  return gitScopeReposForProfile({ ...profile, slug: fields.name }).map((repo) => {
    const entry = given.get(repo);
    if (!entry) throw new GitScopeError("a repository of the profile is not one of the request's");
    return entry;
  });
}

/**
 * The signed list a request's fields give, as the vault keeps it in the approved environment's settings: what a change of
 * the environment starts from (profile-changes.ts environmentRepoList). Throws as environmentRequest does.
 */
export function environmentListOf(fields: unknown): SandboxEnvApprovalRepo[] {
  const problems = environmentFieldProblems(fields);
  if (problems.length > 0) throw new ApprovalShapeError(problems.join("\n"));
  return listedRepos(fields as EnvironmentFields, environmentProfile(fields as EnvironmentFields));
}

/**
 * A request's settings, and the profile its runs read, made from its fields alone. `fields`: exactly as saved; they stay
 * in the profile's record as they are, so the approved environment can say what was asked for.
 */
export function environmentRequest({ requestId, fields: given }: { requestId: string; fields: unknown }): {
  settings: SandboxEnvApprovalSettings;
  config: EnvironmentProfile & { [APPROVED_RECORD_MEMBER]: { fields: EnvironmentFields } };
} {
  const problems = environmentFieldProblems(given);
  if (problems.length > 0) throw new ApprovalShapeError(problems.join("\n"));
  const fields = given as EnvironmentFields;
  const profile = environmentProfile(fields);
  const { orgTokens } = fields;
  return {
    settings: {
      environment: fields.name,
      workspaceId: fields.workspaceId,
      requestId,
      repos: listedRepos(fields, profile),
      network: fields.network,
      ...(orgTokens ? { orgTokens } : {}),
    },
    config: { ...profile, [APPROVED_RECORD_MEMBER]: { fields } },
  };
}

/** The whole approval of a request. `fields`: exactly as saved. `files`: each with the SHA-256 of its text. */
export function environmentApproval(request: {
  requestId: string;
  fields: unknown;
  files: ReadonlyArray<{ path: string; content: string; sha256: string }>;
  requestedBy: string;
}): SandboxEnvApproval {
  const { files, requestedBy } = request;
  const { settings, config } = environmentRequest(request);
  const byPath: Record<string, string> = {};
  for (const { path, content } of files) {
    if (!path || Object.hasOwn(byPath, path)) throw new ApprovalShapeError("two files under one path, or one under none");
    byPath[path] = content;
  }
  if (holdsHiddenCharacter(byPath)) throw new ApprovalShapeError("a file holds a hidden character");
  return {
    settings,
    config: {
      ...config,
      [APPROVED_RECORD_MEMBER]: { ...config[APPROVED_RECORD_MEMBER], files: files.map(({ path, content, sha256 }) => ({ path, sha256, bytes: new TextEncoder().encode(content).length })) },
    },
    files: byPath,
    requestedBy,
  };
}
