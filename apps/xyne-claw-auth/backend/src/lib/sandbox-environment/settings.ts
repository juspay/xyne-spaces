import { posix } from "node:path";
import { z } from "zod";
import { GitScopeError, pushListProblems, repoAddressProblem, type RepoSetupConfig } from "xyne-claw-shared";
import {
  BRANCH_PATTERN,
  ENVIRONMENT_NAME_PATTERN,
  ENV_NAME_PATTERN,
  FOLDER_PATTERN,
  PORT_NAME_PATTERN,
  WORKSPACE_ID_PATTERN,
  environmentProfile,
  environmentTemplate,
  prebuildsDisk,
  resolveRepos,
  type ResolvedRepo,
} from "xyne-claw-shared/sandbox-env/environment-approval";
import { hasHiddenCharacter } from "xyne-claw-shared/sandbox-env/hidden-characters";
import { GITHUB_HOST } from "xyne-claw-shared/sandbox-env/org-tokens";
import { SANDBOX_NETWORKS, SANDBOX_REPO_ACCESS, type SandboxEnvApprovalSettings } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { gatewayOrgOfRepo } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { PLACEHOLDER_PATTERN, type OrgCluster, type SandboxEnvironmentLists } from "./platform.js";

// the parts the browser works out again before an approval (xyne-claw-shared sandbox-env/environment-approval.ts)
export { BRANCH_PATTERN, ENVIRONMENT_NAME_PATTERN, FOLDER_PATTERN, prebuildsDisk, resolveRepos, type ResolvedRepo };

/**
 * What a person fills in to ask for a sandbox environment, and the rules each
 * value has to pass before a request is saved. The same check runs again at
 * approval, on the saved request: nothing the browser sends at approval is read.
 *
 * Not in here, on purpose: the namespace, the service account, the node pool,
 * any Secret, any image outside the platform's list, any port or site of the
 * network. A person cannot set them.
 *
 * Each repository says what its sandboxes may do with it (`access`): "r", read
 * only, or "rw", read and write. It has no default here: the form starts at
 * read only, and a request without it is refused. A read and write one may name
 * the branches its sandboxes may push (`push`): they replace claw/*, and the rules
 * are the git gateway's own (xyne-claw-shared git-scope/push-branches.ts
 * pushListProblems). Left out or empty: claw/*. A read only one names none.
 *
 * Whether the environment has a pre-built disk is the request's own choice (`prebuildDisk`), off when it is left out.
 * On: a builder clones the public GitHub repositories onto a disk of the size chosen (`diskSize`), installs their
 * packages, runs the extra build commands, and each sandbox starts from a snapshot of it. Off: no disk, no builder, no
 * size and no extra build commands; each sandbox clones every repository when it starts, through the git gateway, and
 * its boot steps install what it needs then. The choice is in the profile's record of the request, never in the
 * signed settings, and no change of the profile touches it: a new choice is a new environment.
 */

/** The port the workspace server listens on: always open, so never one a person names. */
export const WORKSPACE_SERVER_PORT = 8888;

/**
 * The one thing a request says about the network. "package-sites": its sandboxes reach the package sites the cluster's
 * gatekeeper lets a workspace reach, and no other. "none": they reach no site. Git works in both, through the git gateway.
 */
export type EnvironmentNetwork = SandboxEnvApprovalSettings["network"];

/**
 * Variables the platform sets itself, or that would re-point a sandbox's git,
 * packages, proxy or nix. A person's variable can never carry one of these
 * names: in a pod a later variable replaces an earlier one of the same name.
 */
const RESERVED_ENV_NAMES = new Set([
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "FTP_PROXY",
  "PATH", "HOME", "USER", "SHELL", "TERM", "LANG", "LC_ALL", "HOSTNAME", "PWD", "IFS",
  "BASH_ENV", "ENV", "PROMPT_COMMAND", "NODE_OPTIONS", "PYTHONSTARTUP", "RUBYOPT", "PERL5OPT", "JAVA_TOOL_OPTIONS",
  "WORKSPACE_TEMPLATE", "CARGO_HOME",
  // these change how the shell runs the platform's own scripts (file-name matching, tracing, lookups)
  "SHELLOPTS", "BASHOPTS", "GLOBIGNORE", "PS4", "CDPATH",
  // these point a package tool at another registry or proxy than the platform's
  "YARN_REGISTRY", "YARN_NPM_REGISTRY_SERVER", "COREPACK_NPM_REGISTRY", "PIP_INDEX_URL", "PIP_EXTRA_INDEX_URL", "PIP_TRUSTED_HOST",
  "CARGO_HTTP_PROXY", "GOPROXY", "GONOPROXY", "GOSUMDB", "GONOSUMDB", "GONOSUMCHECK", "GOPRIVATE", "GOINSECURE", "GOFLAGS",
]);
const RESERVED_ENV_PREFIXES = ["GIT_", "NPM_CONFIG_", "NIX_", "LD_", "DYLD_", "BUNDLE_", "KUBERNETES_", "SSH_", "BUILD_", "EXTRA_BUILD_"];

/** A plain variable is visible to everything in the sandbox, so it must not hold a secret. */
export const SECRET_NAME_PATTERN = /(SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE_KEY|API_?KEY|ACCESS_KEY|AUTH)/;
export const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /:\/\/[^/\s:@]+:[^/\s:@]+@/,
];

/** True for a variable name a person's variable may never carry. */
export function isReservedEnvName(name: string): boolean {
  return RESERVED_ENV_NAMES.has(name) || RESERVED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const positiveMs = z.number().int().positive();

/** What a sandbox may do with a repository, always given: a request's, and one a change of a profile adds (profile-edits.ts). */
export const REPO_ACCESS = z.enum(SANDBOX_REPO_ACCESS, { error: 'must be "r" (read only) or "rw" (read and write)' });

/**
 * A boot step of a request: exactly the fields the form has, nothing more. The stored profile's own step shape
 * takes extra fields (a health check with its own command, for one); in a request those would be commands that
 * run at every start and that the reviewer is never shown.
 */
const requestStepSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("install"), packages: z.array(z.string()), cmd: z.string().optional() }),
  z.strictObject({ type: z.literal("services"), cmd: z.string().min(1) }),
  z.strictObject({ type: z.literal("devserver"), name: z.string().min(1), cmd: z.string().min(1), cwd: z.string().min(1) }),
  z.strictObject({ type: z.literal("run"), label: z.string().min(1), cmd: z.string().min(1), cwd: z.string().optional() }),
]);

/** Text the database cannot keep: a NUL character, or half of a character pair. Found anywhere in a request, by path. */
export function unstorableText(value: unknown, path: string, out: string[]): void {
  if (typeof value === "string") {
    if (/[\0\p{Surrogate}]/u.test(value)) out.push(`${path || "request"}: holds a character that cannot be stored`);
    else if (hasHiddenCharacter(value)) out.push(`${path || "request"}: holds a hidden character, so a reviewer would not see exactly what runs`);
  } else if (Array.isArray(value)) value.forEach((item, index) => unstorableText(item, path ? `${path}.${index}` : String(index), out));
  else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) unstorableText(inner, path ? `${path}.${key}` : key, out);
}

export const settingsShape = z.strictObject({
  name: z.string().regex(ENVIRONMENT_NAME_PATTERN, "must be lowercase letters, digits and dashes, start with a letter, and be at most 40 characters"),
  displayName: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  /** The Spaces workspace whose runs may use the environment. */
  workspaceId: z.string().trim().min(1).max(128).regex(WORKSPACE_ID_PATTERN, "must be a workspace id"),
  /** The first one is the main repository: a run starts in its folder. */
  repos: z
    .array(
      z.strictObject({
        url: z.string().trim().min(1).max(512),
        branch: z.string().regex(BRANCH_PATTERN, "must be a branch name"),
        /** Folder on the disk; when left out, the repository's own name. */
        folder: z.string().regex(FOLDER_PATTERN, "must be letters, digits, '.', '_' or '-', and not start with a dot").optional(),
        /** "r": its sandboxes only fetch it. "rw": they also push, to the branches they may push. */
        access: REPO_ACCESS,
        /** "rw" only: the branches its sandboxes may push, in place of claw/*. Its rules: parseEnvironmentSettings. */
        push: z.array(z.string()).optional(),
      }),
    )
    .min(1)
    .max(20),
  steps: z.array(requestStepSchema).max(30),
  ports: z.record(z.string().regex(PORT_NAME_PATTERN, "port names are letters and digits"), z.number().int().min(1024).max(65535)),
  sessionTimeoutMs: positiveMs.optional(),
  idleTimeoutMs: positiveMs.optional(),
  /** Free text, run once in the builder after the standard install, in the main repository: only with a pre-built disk, and only when that one is on the disk (offDiskProblems). The one thing in a request a reviewer has to read. */
  extraBuildCommands: z.string().max(8000).regex(/^[^\0]*$/, "must not hold a NUL character").optional(),
  image: z.string().min(1),
  /** true: a builder makes the disk each sandbox starts from. Left out or false: no disk (see the top of this file). */
  prebuildDisk: z.boolean().optional(),
  /** Only with prebuildDisk: the disk's size, from the platform's list. */
  diskSize: z.string().min(1).optional(),
  resources: z.string().min(1),
  warmCount: z.number().int().min(0),
  env: z.array(z.strictObject({ name: z.string().regex(ENV_NAME_PATTERN, "must be capital letters, digits and '_'"), value: z.string().max(1000) })).max(40),
  network: z.enum(SANDBOX_NETWORKS),
});

export type EnvironmentSettings = z.infer<typeof settingsShape>;

export type SettingsParseResult = { ok: true; settings: EnvironmentSettings } | { ok: false; problems: string[] };

/** Why a request with no pre-built disk names no disk size. */
export const NO_DISK_SIZE = "only a pre-built disk has a size, and this request does not pre-build one; leave it out, or pre-build a disk";
/** Why a request with no pre-built disk has no extra build commands. */
export const NO_DISK_BUILD_COMMANDS =
  "they run only in the builder of a pre-built disk, and this request does not pre-build one; run the command in a boot step, or pre-build a disk";

/** Every name a generated environment's objects carry. All are derived from the one name; none is typed. */
export function environmentNames(name: string) {
  return {
    disk: `${name}-golden-pvc`,
    builder: `${name}-golden-builder`,
    snapshotPrefix: `${name}-golden-snap`,
    bootSteps: `prebake-${name}`,
    template: environmentTemplate(name),
    warmPool: `${name}-warmpool`,
  };
}

/**
 * How a clone address of this git host starts, up to the repository: the forms a sandbox's git sends to the gateway
 * (generate.ts), each to `<gateway>/<host>/`. GitHub has three. Any other host is a Bitbucket server: its ssh name is
 * `ssh.<host>`, and its HTTPS path has `/scm/` in front of the project, which the gateway's own path has not.
 */
export function gitAddressStarts(host: string): string[] {
  return host === GITHUB_HOST ? [`git@${host}:`, `https://${host}/`, `ssh://git@${host}/`] : [`ssh://git@ssh.${host}/`, `https://${host}/scm/`];
}

/**
 * Text the deploy repo would rewrite. It fills in "{word}" and "{word:key}" wherever they stand in a file, in a
 * person's text too: a build command that says "{sql_ip:main}" would run with a real inside address in it. So a
 * person's text may hold none of the listed ones, and nothing else that has the shape with a key. Ordinary shell
 * ("${NAME}", "${file}", "${file:-default}") stays allowed. Returns the first one found.
 */
export function placeholderIn(text: string, words: readonly string[]): string | null {
  for (const [whole, word] of text.matchAll(PLACEHOLDER_PATTERN)) {
    if (words.includes(whole.includes(":") ? `${word}:` : word!) || /^\{[a-z_]+:[a-z0-9_]/.test(whole)) return whole;
  }
  return null;
}

/** The git hosts the gateway serves. */
export type PlatformGitHosts = Pick<OrgCluster, "gatewayGitHosts">;

/**
 * What GitHub says of a github.com repository (its place on the signed list, host/path) when it is asked with no login
 * (repo-visibility.ts): "public", anybody may read it; "private", it shows it to nobody without a login (a private
 * repository, or none of that name); "unknown", it did not answer.
 */
export type RepoVisibility = ReadonlyMap<string, "public" | "private" | "unknown">;

/** Why a repository is not on an environment's disk: it is not on GitHub, it is private on GitHub, or GitHub did not say. */
export type OffDiskReason = "not-github" | "private" | "unknown";

/**
 * Which repositories a builder puts on the disk, and why the others are not there. A builder has no git key and no
 * token: it clones over HTTPS with no login, so only what anybody may read, a public repository on GitHub. Each other
 * one is cloned by each sandbox when it starts, through the git gateway, which holds the organization's own login.
 * The disk holds fewer repositories than the profile, never more.
 */
export function diskPlan(repos: readonly ResolvedRepo[], visibility: RepoVisibility): { onDisk: ResolvedRepo[]; offDisk: Array<ResolvedRepo & { reason: OffDiskReason }> } {
  const onDisk: ResolvedRepo[] = [];
  const offDisk: Array<ResolvedRepo & { reason: OffDiskReason }> = [];
  for (const repo of repos) {
    const seen = repo.host === GITHUB_HOST ? (visibility.get(repo.scopeRepo) ?? "unknown") : "not-github";
    if (seen === "public") onDisk.push(repo);
    else offDisk.push({ ...repo, reason: seen });
  }
  return { onDisk, offDisk };
}

/** Why a repository is not on the disk, in words. `host`: its git host, named when it is not GitHub. */
export function offDiskWhy(repo: { reason: OffDiskReason; host: string }): string {
  switch (repo.reason) {
    case "not-github":
      return `it is on ${repo.host}, not on GitHub`;
    case "private":
      return "GitHub does not show it to somebody who is not signed in: it is private, or there is no repository of that name";
    case "unknown":
      return "GitHub did not say whether it is public; try again in a few minutes";
  }
}

/**
 * What the git gateway does with a list that mixes public and private repositories (git-gateway visibility.ts): it
 * gives such a sandbox no git at all. Said wherever a repository is off the disk; it never refuses a request.
 */
export const MIXED_LIST_NOTE =
  "When the list of repositories mixes public and private ones, the git gateway gives its sandboxes no git at all, so keep all of them public or all of them private.";

/**
 * A refusal for a repository off the disk. `waitsFor`: the github.com repositories GitHub did not say anything of,
 * when that is all that refuses it, so it may pass once GitHub answers; empty when it is refused whatever GitHub says.
 */
export interface OffDiskProblem {
  problem: string;
  waitsFor: string[];
}

/** The repositories off the disk, by their folder: what a refusal says of each, and the place on the list GitHub did not answer for. */
export type OffDiskFolders = ReadonlyMap<string, { why: string; unanswered: string | null }>;

/** The folders of diskPlan's repositories off the disk, as a refusal names them. */
export const offDiskFolders = (offDisk: ReadonlyArray<ResolvedRepo & { reason: OffDiskReason }>): Map<string, { why: string; unanswered: string | null }> =>
  new Map(offDisk.map((repo) => [repo.folder, { why: offDiskWhy(repo), unanswered: repo.reason === "unknown" ? repo.scopeRepo : null }]));

/**
 * A problem for each install step, among `steps`, whose packages are in a repository off the disk. Each package is
 * installed in its own folder, worked out from the main repository's folder (`npm ci` runs there). A step with its own
 * command runs it once for each package, in no set folder: its packages' folders count as for any other step, and the
 * main repository's folder too.
 * `steps`: a request's or a profile's, as they are written; only install steps with packages are looked at, and only
 * those `which` takes (by their index), when it is given.
 */
export function installStepProblems(steps: readonly unknown[], mainFolder: string, off: OffDiskFolders, which: (index: number) => boolean = () => true): OffDiskProblem[] {
  const found: OffDiskProblem[] = [];
  steps.forEach((step, index) => {
    if (!which(index) || !isInstallStep(step)) return;
    const folders = step.packages.flatMap((pkg) => packageFolder(mainFolder, pkg) ?? []);
    const hits = [...new Set(step.cmd ? [mainFolder, ...folders] : folders)].flatMap((folder) => {
      const repo = off.get(folder);
      return repo ? [{ folder, ...repo }] : [];
    });
    if (hits.length === 0) return;
    // a repository that is off the disk whatever GitHub says is the one named
    const shown = hits.find((hit) => hit.unanswered === null) ?? hits[0]!;
    const waitsFor = hits.every((hit) => hit.unanswered !== null) ? hits.map((hit) => hit.unanswered!) : [];
    found.push({ problem: `steps.${index}: installs packages in ${shown.folder}, which is not on the disk (${shown.why}). Packages are installed only for a repository on the disk; remove this step`, waitsFor });
  });
  return found;
}

/**
 * The repository folder a package is installed in, as the sandbox works it out: it runs `cd <workDir>/<package>`, and
 * workDir is /workspace/<main folder> (xyne-claw-shared tools/sandbox/tools.ts). A way round through /workspace
 * (../../workspace/lib) still lands in a repository's folder; null for a path out of /workspace, where no repository is.
 */
function packageFolder(mainFolder: string, pkg: string): string | null {
  const path = posix.normalize(`/workspace/${mainFolder}/${pkg}`);
  return path.startsWith("/workspace/") ? path.slice("/workspace/".length).split("/")[0]! : null;
}

const isInstallStep = (step: unknown): step is { type: "install"; packages: string[]; cmd?: unknown } => {
  if (step === null || typeof step !== "object") return false;
  const { type, packages } = step as { type?: unknown; packages?: unknown };
  return type === "install" && Array.isArray(packages) && packages.length > 0 && packages.every((pkg) => typeof pkg === "string");
};

/**
 * What a request may not ask of a repository that is not on the disk: no package is installed for it in advance, and
 * the extra build commands run in the main repository on the disk. Returns a problem for each install step whose
 * packages are in such a repository, and for extra build commands when the main repository is one.
 */
export function offDiskFindings(settings: EnvironmentSettings, visibility: RepoVisibility): OffDiskProblem[] {
  // with no disk, every install step runs in the sandbox after its clone, and there are no extra build commands (parseEnvironmentSettings)
  if (!prebuildsDisk(settings)) return [];
  const repos = resolveRepos(settings);
  const { offDisk } = diskPlan(repos, visibility);
  const off = offDiskFolders(offDisk);
  const main = repos[0]!;
  const found: OffDiskProblem[] = [];
  const mainOff = off.get(main.folder);
  if (settings.extraBuildCommands?.trim() && mainOff) {
    found.push({
      problem: `extraBuildCommands: they run in the main repository, which is not on the disk (${mainOff.why}). Remove them, or run the command in a boot step`,
      waitsFor: mainOff.unanswered === null ? [] : [mainOff.unanswered],
    });
  }
  found.push(...installStepProblems(settings.steps, main.folder, off));
  return found;
}

/** offDiskFindings, in words. */
export const offDiskProblems = (settings: EnvironmentSettings, visibility: RepoVisibility): string[] => offDiskFindings(settings, visibility).map(({ problem }) => problem);

/** Whether a text is the name of a git branch, as far as a request takes one. */
export function isBranchName(branch: string): boolean {
  return BRANCH_PATTERN.test(branch) && !branch.includes("..") && !branch.includes("//") && !branch.endsWith("/") && !branch.endsWith(".lock");
}

/** Why no sandbox could clone from this git host, or null: the git gateway does not serve it. */
export const gatewayHostProblem = (host: string, gatewayGitHosts: readonly string[]): string | null =>
  gatewayGitHosts.includes(host) ? null : `the git gateway doesn't serve ${host}, so no sandbox could clone it`;

/**
 * Why the git gateway can't serve this repository to a sandbox: its host is not one the gateway serves, or the gateway
 * could have no token for it, or a sandbox's git would not send its address to the gateway. `gatewayGitHosts`: null
 * while the platform's cluster values are missing; then only what needs none of them is checked.
 */
export function gatewayRepoProblems(repo: ResolvedRepo, gatewayGitHosts: readonly string[] | null): string[] {
  const unserved = gatewayGitHosts && gatewayHostProblem(repo.host, gatewayGitHosts);
  if (unserved) return [unserved];
  const problems: string[] = [];
  // the git gateway fetches with one token per GitHub owner or Bitbucket project
  if (!gatewayOrgOfRepo(repo.scopeRepo)) {
    problems.push(`${repo.path.startsWith("~") ? "a personal space has no Bitbucket project" : "this repository belongs to no GitHub owner or Bitbucket project"}, so the git gateway can have no token for it; use a repository of an org or a project`);
  }
  // any other form of the address would not be sent to the gateway from inside a sandbox, and nothing else answers there
  if (gatewayGitHosts?.includes(repo.host) && !gitAddressStarts(repo.host).some((start) => repo.url.startsWith(start))) {
    problems.push(`write this repository's clone address as ${gitAddressStarts(repo.host).map((start) => `${start}…`).join(" or ")}; a sandbox's git sends only these to the git gateway`);
  }
  return problems;
}

/**
 * Checks a request's settings: the shape, then every rule that needs the
 * platform's lists. Returns every problem found, each naming its field. A
 * problem never repeats a variable's value or a repository address.
 * `gitHosts`: the platform's cluster values as the request's Claw org has them (clusterFor); null while they are missing.
 */
export function parseEnvironmentSettings(input: unknown, lists: SandboxEnvironmentLists, gitHosts: PlatformGitHosts | null): SettingsParseResult {
  const gatewayGitHosts = gitHosts?.gatewayGitHosts ?? null;
  const unstorable: string[] = [];
  unstorableText(input, "", unstorable);
  if (unstorable.length > 0) return { ok: false, problems: unstorable };
  const parsed = settingsShape.safeParse(input);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`) };
  }
  const settings = parsed.data;
  const problems: string[] = [];

  if (!Object.hasOwn(lists.images, settings.image)) problems.push("image: not on the list of base images");
  if (prebuildsDisk(settings)) {
    if (settings.diskSize === undefined) problems.push("diskSize: a pre-built disk needs a size");
    else if (!lists.diskSizes.includes(settings.diskSize)) problems.push("diskSize: not on the list of disk sizes");
  } else {
    if (settings.diskSize !== undefined) problems.push(`diskSize: ${NO_DISK_SIZE}`);
    if (settings.extraBuildCommands !== undefined) problems.push(`extraBuildCommands: ${NO_DISK_BUILD_COMMANDS}`);
  }
  if (!Object.hasOwn(lists.resourceSizes, settings.resources)) problems.push("resources: not on the list of CPU and memory sizes");
  if (settings.warmCount < lists.warmCount.min || settings.warmCount > lists.warmCount.max) {
    problems.push(`warmCount: must be between ${lists.warmCount.min} and ${lists.warmCount.max}`);
  }

  settings.repos.forEach((repo, index) => {
    const problem = repoAddressProblem(repo.url);
    if (problem) problems.push(`repos.${index}.url: ${problem}; write the repository's plain clone address`);
    if (!isBranchName(repo.branch)) problems.push(`repos.${index}.branch: must be a branch name`);
    problems.push(...pushListProblems(repo.push, repo.access, repo.branch).map((problem) => `repos.${index}.${problem}`));
  });
  if (problems.length === 0) {
    try {
      const resolved = resolveRepos(settings);
      const folders = new Set<string>();
      const listed = new Set<string>();
      resolved.forEach((repo, index) => {
        if (!FOLDER_PATTERN.test(repo.folder)) problems.push(`repos.${index}.folder: give this repository a folder name (letters, digits, '.', '_' or '-')`);
        if (repo.folder === "lost+found") problems.push(`repos.${index}.folder: that name is taken by the disk`);
        if (folders.has(repo.folder)) problems.push(`repos.${index}.folder: two repositories cannot share a folder`);
        if (listed.has(repo.scopeRepo)) problems.push(`repos.${index}.url: this repository is listed twice`);
        problems.push(...gatewayRepoProblems(repo, gatewayGitHosts).map((problem) => `repos.${index}.url: ${problem}`));
        folders.add(repo.folder);
        listed.add(repo.scopeRepo);
      });
    } catch (err) {
      if (!(err instanceof GitScopeError)) throw err;
      problems.push(`repos: ${err.message}`);
    }
  }

  const filledIn = (text: string, field: string): void => {
    const found = placeholderIn(text, lists.placeholderWords);
    if (found) problems.push(`${field}: holds "${found}", which the deploy repo would replace with a value of its own; write it another way (a variable name in capital letters is fine)`);
  };
  settings.repos.forEach((repo, index) => filledIn(repo.url, `repos.${index}.url`));
  for (const variable of settings.env) filledIn(variable.value, `env.${variable.name}`);
  filledIn(settings.extraBuildCommands ?? "", "extraBuildCommands");

  const ports = new Set<number>();
  for (const [name, port] of Object.entries(settings.ports)) {
    if (port === WORKSPACE_SERVER_PORT) problems.push(`ports.${name}: ${WORKSPACE_SERVER_PORT} is the workspace server's port and is always open`);
    if (ports.has(port)) problems.push(`ports.${name}: this port is named twice`);
    ports.add(port);
  }
  if (Object.keys(settings.ports).length > 16) problems.push("ports: at most 16 ports");

  const envNames = new Set<string>();
  for (const variable of settings.env) {
    if (envNames.has(variable.name)) problems.push(`env.${variable.name}: named twice`);
    envNames.add(variable.name);
    if (isReservedEnvName(variable.name)) {
      problems.push(`env.${variable.name}: this name is kept for the platform`);
    } else if (/[\0\r\n]/.test(variable.value)) {
      problems.push(`env.${variable.name}: the value must be one line`);
    } else if (SECRET_NAME_PATTERN.test(variable.name) || SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(variable.value))) {
      problems.push(`env.${variable.name}: looks like a secret; a plain variable is visible to everything in the sandbox`);
    }
  }

  // Both are kept as plain text: the build commands in a deploy file, the boot steps in the profile.
  const holdsSecret = (text: string): boolean => SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(text));
  if (settings.extraBuildCommands && holdsSecret(settings.extraBuildCommands)) {
    problems.push("extraBuildCommands: looks like it holds a secret; this text is written into a deploy file");
  }
  settings.steps.forEach((step, index) => {
    if ("cmd" in step && typeof step.cmd === "string" && holdsSecret(step.cmd)) problems.push(`steps.${index}: looks like it holds a secret; a boot step is kept as plain text in the profile`);
  });

  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}

/** The profile a run reads, as an approval has it: made from the settings alone. */
export const profileFromSettings = (settings: EnvironmentSettings): RepoSetupConfig => environmentProfile(settings) as RepoSetupConfig;
