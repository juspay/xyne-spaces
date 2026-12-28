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

/** A run whose profiles aren't loaded has none: only claw-auth knows which built-ins its org switched off. */
const NOT_LOADED: RepoConfigMap = Object.freeze({});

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

/**
 * Whether a profile is a built-in, one the vault has its own copy of. A workspace's own profile is
 * always stamped with its workspace (buildEffectiveRepoConfigs); a built-in never is, also when the
 * org edited it.
 */
export function isBuiltInProfile(config: RepoSetupConfig): boolean {
  return !config.workspaceId;
}

/** Whether the vault signs a list for this profile: a built-in the run was given, or a workspace's own that claw-auth says is listed. */
export function getsSandbox(config: RepoSetupConfig): boolean {
  return isBuiltInProfile(config) || config.listed === true;
}

/** A built-in's template in code, whatever the org's edit says; undefined for any other key. */
export function builtInTemplate(key: string): string | undefined {
  return Object.hasOwn(REPO_CONFIGS, key) ? REPO_CONFIGS[key]?.template : undefined;
}

/** Built-ins plus the given workspace's profiles; no workspace → built-ins only. */
export function repoConfigsForWorkspace(configs: RepoConfigMap, workspaceId: string | undefined): RepoConfigMap {
  return Object.fromEntries(
    Object.entries(configs).filter(([, config]) => !config.workspaceId || config.workspaceId === workspaceId),
  );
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

/** The current run's profiles as last loaded, none before that; outside a run the built-ins. */
export function getCachedRepoConfigs(): RepoConfigMap {
  const key = scopeOf();
  if (!loader || key === undefined) return REPO_CONFIGS;
  return entries.get(key)?.cached ?? NOT_LOADED;
}

function refresh(entry: Entry): Promise<RepoConfigMap> {
  if (!entry.inflight && loader) {
    const owned = entries;
    entry.inflight = loader()
      .then((map) => {
        if (entries === owned) {
          entry.cached = map;
          entry.nextFetchAt = Date.now() + TTL_MS;
        }
        return map;
      })
      .catch(() => {
        if (entries === owned) entry.nextFetchAt = Date.now() + ERROR_RETRY_MS;
        return entry.cached ?? NOT_LOADED;
      })
      .finally(() => {
        entry.inflight = null;
      });
  }
  return entry.inflight ?? Promise.resolve(entry.cached ?? NOT_LOADED);
}

/** The current run's profiles; none while they can't be loaded. */
export async function getRepoConfigs(): Promise<RepoConfigMap> {
  const key = scopeOf();
  if (!loader || key === undefined) return REPO_CONFIGS;
  const entry = entryFor(key);
  if (Date.now() < entry.nextFetchAt) return entry.cached ?? NOT_LOADED;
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
