import type { RepoSetupConfig } from "./tools.js";
import { REPO_CONFIGS } from "./repo-configs.js";

export type RepoConfigMap = Record<string, RepoSetupConfig>;
export type RepoConfigLoader = () => Promise<RepoConfigMap>;

export interface RepoConfigOverride {
  key: string;
  config: RepoSetupConfig;
  enabled: boolean;
  workspaceId?: string | null;
}

const TTL_MS = Math.max(5_000, Number(process.env["SANDBOX_REPO_CONFIG_TTL_MS"] ?? 60_000));
const ERROR_RETRY_MS = 10_000;

/** Which run's profiles the caller is asking for; undefined = no run, built-ins only. */
export type RepoConfigScope = () => string | undefined;

interface Entry {
  cached: RepoConfigMap | null;
  nextFetchAt: number;
  inflight: Promise<RepoConfigMap> | null;
}

/** Runs whose profiles are kept at once; the oldest is dropped past it. */
const MAX_SCOPES = 1_000;

let loader: RepoConfigLoader | null = null;
const UNSCOPED: RepoConfigScope = () => "";
let scopeOf = UNSCOPED;
let entries = new Map<string, Entry>();

/**
 * Built-ins overlaid by stored rows. A row with NO workspace owner that carries a built-in's key
 * overrides that built-in for everyone (an admin's override). A row that HAS an owner never does:
 * a workspace's own profile saved under a key that later became a built-in is ignored, the built-in
 * stays, and that row can neither change nor switch off a profile every workspace shares. Any other
 * row needs a workspace: an unowned row shows nowhere, and with `workspaceId` given only that
 * workspace's rows are kept (undefined keeps every workspace's, stamped with `workspaceId`, for the
 * runtime cache).
 */
export function buildEffectiveRepoConfigs(
  overrides: readonly RepoConfigOverride[],
  base: RepoConfigMap = REPO_CONFIGS,
  workspaceId?: string | null,
): RepoConfigMap {
  const merged: RepoConfigMap = { ...base };
  for (const override of overrides) {
    const builtIn = Object.hasOwn(base, override.key);
    const owner = override.workspaceId ?? null;
    if (builtIn && owner) continue;
    if (!builtIn && (!owner || (workspaceId !== undefined && owner !== workspaceId))) continue;
    if (!override.enabled) delete merged[override.key];
    else merged[override.key] = builtIn ? override.config : { ...override.config, workspaceId: owner! };
  }
  return merged;
}

/** Built-ins plus the given workspace's profiles; no workspace → built-ins only. */
export function repoConfigsForWorkspace(configs: RepoConfigMap, workspaceId: string | undefined): RepoConfigMap {
  return Object.fromEntries(
    Object.entries(configs).filter(([, config]) => !config.workspaceId || config.workspaceId === workspaceId),
  );
}

/** A built-in profile: its key in the runtime's own REPO_CONFIGS. The vault signs its repos from its own copy of the same file. */
export function isBuiltInProfile(key: string | undefined): boolean {
  return key !== undefined && Object.hasOwn(REPO_CONFIGS, key);
}

/** A built-in profile as the runtime's own code has it; undefined for any other key. */
export function builtInProfile(key: string | undefined): RepoSetupConfig | undefined {
  return isBuiltInProfile(key) ? REPO_CONFIGS[key!] : undefined;
}

/** A built-in profile whose code copy has no repository (e.g. "browser"): only such a profile gets a sandbox with no repo. */
export function isNoRepoBuiltIn(key: string | undefined): boolean {
  const own = builtInProfile(key);
  return own !== undefined && !own.repoUrl;
}

/**
 * The loader's map with every built-in it names as the runtime's own code has it, whatever the loader says about it: a
 * built-in's setup (what a sandbox clones and runs) never comes from claw-auth. Which built-ins a run has is still the
 * loader's (its org may have switched one off). Set once, where the cache is, so every reader agrees.
 */
function withCodeBuiltIns(map: RepoConfigMap): RepoConfigMap {
  return Object.fromEntries(Object.entries(map).map(([key, config]) => [key, builtInProfile(key) ?? config]));
}

/**
 * `next` loads the profiles of the run `scope` names (the runtime: that run's, from claw-auth, by
 * its token). Each run's are kept apart; with no `scope`, one set for everyone (tests).
 */
export function setRepoConfigLoader(next: RepoConfigLoader | null, scope?: RepoConfigScope): void {
  loader = next;
  scopeOf = scope ?? UNSCOPED;
  entries = new Map();
}

function entryFor(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { cached: null, nextFetchAt: 0, inflight: null };
    entries.set(key, entry);
    if (entries.size > MAX_SCOPES) entries.delete(entries.keys().next().value!);
  }
  return entry;
}

/** The current run's profiles as last loaded; built-ins when none are yet. */
export function getCachedRepoConfigs(): RepoConfigMap {
  const key = scopeOf();
  return (key === undefined ? undefined : entries.get(key)?.cached) ?? REPO_CONFIGS;
}

function refresh(entry: Entry): Promise<RepoConfigMap> {
  if (!entry.inflight && loader) {
    const owned = entries;
    entry.inflight = loader()
      .then((loaded) => {
        const map = withCodeBuiltIns(loaded);
        if (entries === owned) {
          entry.cached = map;
          entry.nextFetchAt = Date.now() + TTL_MS;
        }
        return map;
      })
      .catch(() => {
        if (entries === owned) entry.nextFetchAt = Date.now() + ERROR_RETRY_MS;
        return entry.cached ?? REPO_CONFIGS;
      })
      .finally(() => {
        entry.inflight = null;
      });
  }
  return entry.inflight ?? Promise.resolve(entry.cached ?? REPO_CONFIGS);
}

/** The current run's profiles. */
export async function getRepoConfigs(): Promise<RepoConfigMap> {
  const key = scopeOf();
  if (!loader || key === undefined) return REPO_CONFIGS;
  const entry = entryFor(key);
  if (Date.now() < entry.nextFetchAt) return entry.cached ?? REPO_CONFIGS;
  if (entry.cached) {
    void refresh(entry);
    return entry.cached;
  }
  return refresh(entry);
}

export async function getRepoConfigsFor(workspaceId: string | undefined): Promise<RepoConfigMap> {
  return repoConfigsForWorkspace(await getRepoConfigs(), workspaceId);
}

export async function getRepoConfig(key: string): Promise<RepoSetupConfig | undefined> {
  return (await getRepoConfigs())[key];
}
