import { z } from "zod";
import { GitScopeError, gitScopeReposForProfile, repoAddressProblem, type RepoSetupConfig } from "xyne-claw-shared";
import { setupStepSchema } from "../sandbox-repo-configs.js";
import type { SandboxEnvironmentLists } from "./platform.js";

/**
 * What a person fills in to ask for a sandbox environment, and the rules each
 * value has to pass before a request is saved. The same check runs again at
 * approval, on the saved request: nothing the browser sends at approval is read.
 *
 * Not in here, on purpose: the namespace, the service account, the node pool,
 * any Secret, any image outside the platform's list. A person cannot set them.
 */

/** Lowercase letters, digits and dashes; starts with a letter. Short enough that every name derived from it fits a Kubernetes name. */
export const ENVIRONMENT_NAME_PATTERN = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** The port the workspace server listens on: always open, so never one a person names. */
export const WORKSPACE_SERVER_PORT = 8888;

const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const FOLDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PORT_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const DOMAIN_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Names that only ever point inside: a site list is for the outside world. */
const INSIDE_SUFFIXES = [".local", ".localhost", ".internal", ".svc", ".lan", ".home.arpa"];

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
]);
const RESERVED_ENV_PREFIXES = ["GIT_", "NPM_CONFIG_", "NIX_", "LD_", "DYLD_", "BUNDLE_", "KUBERNETES_", "SSH_", "BUILD_", "EXTRA_BUILD_"];

/** A plain variable is visible to everything in the sandbox, so it must not hold a secret. */
const SECRET_NAME_PATTERN = /(SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE_KEY|API_?KEY|ACCESS_KEY|AUTH)/;
const SECRET_VALUE_PATTERNS = [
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

const positiveMs = z.number().int().positive();

const settingsShape = z.strictObject({
  name: z.string().regex(ENVIRONMENT_NAME_PATTERN, "must be lowercase letters, digits and dashes, start with a letter, and be at most 40 characters"),
  displayName: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  /** The Spaces workspace whose runs may use the environment. */
  workspaceId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/, "must be a workspace id"),
  /** The first one is the main repository: a run starts in its folder. */
  repos: z
    .array(
      z.strictObject({
        url: z.string().trim().min(1).max(512),
        branch: z.string().regex(BRANCH_PATTERN, "must be a branch name"),
        /** Folder on the disk; when left out, the repository's own name. */
        folder: z.string().regex(FOLDER_PATTERN, "must be letters, digits, '.', '_' or '-', and not start with a dot").optional(),
      }),
    )
    .min(1)
    .max(20),
  steps: z.array(setupStepSchema).max(30),
  ports: z.record(z.string().regex(PORT_NAME_PATTERN, "port names are letters and digits"), z.number().int().min(1024).max(65535)),
  sessionTimeoutMs: positiveMs.optional(),
  idleTimeoutMs: positiveMs.optional(),
  /** Free text, run once in the builder after the standard install. The one thing in a request a reviewer has to read. */
  extraBuildCommands: z.string().max(8000).regex(/^[^\0]*$/, "must not hold a NUL character").optional(),
  image: z.string().min(1),
  diskSize: z.string().min(1),
  resources: z.string().min(1),
  warmCount: z.number().int().min(0),
  env: z.array(z.strictObject({ name: z.string().regex(ENV_NAME_PATTERN, "must be capital letters, digits and '_'"), value: z.string().max(1000) })).max(40),
  internet: z.strictObject({
    /** The platform's list of package-manager domains. */
    packageManagers: z.boolean(),
    /** More site names, each one exact: no wildcard, no address, no port. */
    domains: z.array(z.string()).max(50),
  }),
});

export type EnvironmentSettings = z.infer<typeof settingsShape>;

export type SettingsParseResult = { ok: true; settings: EnvironmentSettings } | { ok: false; problems: string[] };

export interface ResolvedRepo {
  url: string;
  branch: string;
  folder: string;
  /** host/path, as it stands on the signed list. */
  scopeRepo: string;
  host: string;
  path: string;
}

/** Every name a generated environment's objects carry. All are derived from the one name; none is typed. */
export function environmentNames(name: string) {
  return {
    disk: `${name}-golden-pvc`,
    builder: `${name}-golden-builder`,
    snapshotPrefix: `${name}-golden-snap`,
    bootSteps: `prebake-${name}`,
    template: `${name}-workspace-template`,
    warmPool: `${name}-warmpool`,
    networkAddOn: `${name}-egress-proxy`,
    proxyList: `egress-proxy-allow-${name}`,
  };
}

/** The repositories of a request, each with its folder and its place on the signed list. Throws GitScopeError for an address that cannot be listed. */
export function resolveRepos(settings: Pick<EnvironmentSettings, "repos">): ResolvedRepo[] {
  return settings.repos.map((repo) => {
    const [scopeRepo] = gitScopeReposForProfile({ repoUrl: repo.url });
    if (!scopeRepo) throw new GitScopeError("a repository address is empty");
    const slash = scopeRepo.indexOf("/");
    const path = scopeRepo.slice(slash + 1);
    return { url: repo.url, branch: repo.branch, folder: repo.folder ?? path.slice(path.lastIndexOf("/") + 1), scopeRepo, host: scopeRepo.slice(0, slash), path };
  });
}

function domainProblem(domain: string, refused: readonly string[]): string | null {
  if (!DOMAIN_PATTERN.test(domain)) return "must be one exact site name (lowercase, no wildcard, no address, no port, no path)";
  if (INSIDE_SUFFIXES.some((suffix) => domain.endsWith(suffix))) return "is an inside name; a site list is for outside sites";
  if (refused.some((host) => domain === host || domain.endsWith(`.${host}`))) return "is a git host; git goes through the gateway only";
  return null;
}

/**
 * Checks a request's settings: the shape, then every rule that needs the
 * platform's lists. Returns every problem found, each naming its field. A
 * problem never repeats a variable's value or a repository address.
 */
export function parseEnvironmentSettings(input: unknown, lists: SandboxEnvironmentLists): SettingsParseResult {
  const parsed = settingsShape.safeParse(input);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`) };
  }
  const settings = parsed.data;
  const problems: string[] = [];

  if (!Object.hasOwn(lists.images, settings.image)) problems.push("image: not on the list of base images");
  if (!lists.diskSizes.includes(settings.diskSize)) problems.push("diskSize: not on the list of disk sizes");
  if (!Object.hasOwn(lists.resourceSizes, settings.resources)) problems.push("resources: not on the list of CPU and memory sizes");
  if (settings.warmCount < lists.warmCount.min || settings.warmCount > lists.warmCount.max) {
    problems.push(`warmCount: must be between ${lists.warmCount.min} and ${lists.warmCount.max}`);
  }

  settings.repos.forEach((repo, index) => {
    const problem = repoAddressProblem(repo.url);
    if (problem) problems.push(`repos.${index}.url: ${problem}; write the repository's plain clone address`);
    if (repo.branch.includes("..") || repo.branch.endsWith("/") || repo.branch.endsWith(".lock") || repo.branch.includes("//")) {
      problems.push(`repos.${index}.branch: must be a branch name`);
    }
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
        folders.add(repo.folder);
        listed.add(repo.scopeRepo);
      });
    } catch (err) {
      if (!(err instanceof GitScopeError)) throw err;
      problems.push(`repos: ${err.message}`);
    }
  }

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
    if (RESERVED_ENV_NAMES.has(variable.name) || RESERVED_ENV_PREFIXES.some((prefix) => variable.name.startsWith(prefix))) {
      problems.push(`env.${variable.name}: this name is kept for the platform`);
    } else if (/[\0\r\n]/.test(variable.value)) {
      problems.push(`env.${variable.name}: the value must be one line`);
    } else if (SECRET_NAME_PATTERN.test(variable.name) || SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(variable.value))) {
      problems.push(`env.${variable.name}: looks like a secret; a plain variable is visible to everything in the sandbox`);
    }
  }

  const domains = new Set<string>();
  settings.internet.domains.forEach((domain, index) => {
    const problem = domainProblem(domain, lists.refusedInternetHosts);
    if (problem) problems.push(`internet.domains.${index}: ${problem}`);
    else if (domains.has(domain)) problems.push(`internet.domains.${index}: listed twice`);
    domains.add(domain);
  });

  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}

/** The site names an environment may reach through the proxy: empty means no internet at all. */
export function allowedDomains(settings: EnvironmentSettings, lists: SandboxEnvironmentLists): string[] {
  const names = new Set<string>(settings.internet.domains);
  if (settings.internet.packageManagers) for (const domain of lists.packageManagerDomains) names.add(domain);
  return [...names].sort();
}

/**
 * The profile a run reads, written from a request's settings. Its template is
 * the environment's own, derived from its name: this is the one place the two
 * are tied together.
 */
export function profileFromSettings(settings: EnvironmentSettings): RepoSetupConfig {
  const [main, ...aux] = resolveRepos(settings);
  if (!main) throw new GitScopeError("an environment needs at least one repository");
  return {
    slug: `sandbox-${settings.name}-setup`,
    name: settings.displayName,
    description: settings.description,
    repoUrl: main.url,
    defaultBranch: main.branch,
    cloneDepth: 1,
    workDir: `/workspace/${main.folder}`,
    template: environmentNames(settings.name).template,
    ...(settings.sessionTimeoutMs !== undefined ? { sessionTimeoutMs: settings.sessionTimeoutMs } : {}),
    ...(settings.idleTimeoutMs !== undefined ? { idleTimeoutMs: settings.idleTimeoutMs } : {}),
    steps: settings.steps as RepoSetupConfig["steps"],
    ...(Object.keys(settings.ports).length > 0 ? { ports: settings.ports } : {}),
    ...(aux.length > 0
      ? { auxRepos: aux.map((repo) => ({ name: repo.folder, url: repo.url, defaultBranch: repo.branch, workDir: `/workspace/${repo.folder}` })) }
      : {}),
  };
}
