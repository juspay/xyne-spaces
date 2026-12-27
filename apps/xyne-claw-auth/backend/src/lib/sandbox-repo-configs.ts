import { z } from "zod";
import {
  DEFAULT_REPO_CONFIGS,
  GitScopeError,
  buildEffectiveRepoConfigs,
  cleanRepoAddress,
  gitScopeReposForProfile,
  repoAddressProblem,
  templateRuleProblem,
  isPushBranchPattern,
  PUSH_BRANCH_PATTERN_HELP,
  type RepoConfigMap,
  type RepoConfigOverride,
  type RepoSetupConfig,
} from "xyne-claw-shared";
import { sandboxRepoConfigRepository } from "../repositories/index.js";
import { orgSandboxProfiles } from "./data-plane.js";
import { errMsg } from "./errors.js";
import { createLogger } from "../logger.js";

const log = createLogger("sandbox-repo-configs");

export const SANDBOX_REPO_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const positiveMs = z.number().int().positive();

const healthCheckSchema = z.looseObject({
  cmd: z.string().min(1),
  successCondition: z.enum(["all-healthy", "all-up"]),
  intervalMs: positiveMs,
  timeoutMs: positiveMs,
});

const setupStepSchema = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("install"), packages: z.array(z.string()), cmd: z.string().optional() }),
  z.looseObject({
    type: z.literal("services"),
    cmd: z.string().min(1),
    healthCheck: healthCheckSchema.optional(),
    markerPath: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("devserver"),
    name: z.string().min(1),
    cmd: z.string().min(1),
    cwd: z.string().min(1),
    markerPath: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("run"),
    label: z.string().min(1),
    cmd: z.string().min(1),
    cwd: z.string().optional(),
    timeoutMs: positiveMs.optional(),
  }),
]);

/** Branches a sandbox may push, by repo (host/path). Checked when saved; a sandbox gets those of the vault's own copy of a built-in (a custom profile gets no sandbox). */
const pushBranchesSchema = z.record(z.string(), z.array(z.string().refine(isPushBranchPattern, `must be ${PUSH_BRANCH_PATTERN_HELP}`)).min(1));

const auxRepoSchema = z.looseObject({
  name: z.string().min(1),
  url: z.string().min(1),
  defaultBranch: z.string().min(1),
  workDir: z.string().min(1),
});

export const repoSetupConfigSchema = z.looseObject({
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  repoUrl: z.string().min(1).optional(),
  pushBranches: pushBranchesSchema.optional(),
  defaultBranch: z.string(),
  cloneDepth: z.number().int().nonnegative().optional(),
  cloneTimeoutMs: positiveMs.optional(),
  workDir: z.string().min(1),
  template: z.string().min(1),
  sessionTimeoutMs: positiveMs.optional(),
  idleTimeoutMs: positiveMs.optional(),
  readyTimeoutMs: positiveMs.optional(),
  writeSessionTimeoutMs: positiveMs.optional(),
  writeIdleTimeoutMs: positiveMs.optional(),
  readFirst: z.boolean().optional(),
  steps: z.array(setupStepSchema),
  ports: z.record(z.string(), z.number().int().positive()).optional(),
  auxRepos: z.array(auxRepoSchema).optional(),
  skipBakedCloneWait: z.boolean().optional(),
});

export type RepoConfigParseResult = { ok: true; config: RepoSetupConfig } | { ok: false; error: string };

export function parseRepoSetupConfig(input: unknown): RepoConfigParseResult {
  const parsed = repoSetupConfigSchema.safeParse(input);
  if (parsed.success) {
    // Ownership lives on the row; a pasted or stored workspaceId must not re-scope the profile, nor `listed` list it.
    const { workspaceId: _ignored, listed: _listed, ...config } = parsed.data;
    return { ok: true, config: config as RepoSetupConfig };
  }
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  return { ok: false, error: `${where}${issue?.message ?? "invalid config"}` };
}

/**
 * The part of a stored row the profile functions below read. Each of them takes an org and reads
 * only that org's rows: an org's edit of a built-in and its workspaces' profiles are its own.
 */
export interface StoredRepoConfigRow {
  orgId: string | null;
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string | null;
}

/**
 * What each template's disk holds for `orgId`, for the template rule: the profiles that
 * have NO workspace owner. A template holds the repos of every such profile
 * that names it. The one place that knows where that comes from; the save
 * check takes its record from here; the vault, which signs the lists, applies the
 * same rule with its own copy of the built-ins.
 *
 *  - the profiles that ship in code, while that file has any;
 *  - every row of the org with no workspace owner (its admin's), switched on or
 *    off: switching a profile off does not empty a disk;
 *  - a stored row that carries the key of a code profile is kept NEXT TO it,
 *    not instead of it, so a row can never make the record smaller.
 * A workspace's own row is never part of the record: a workspace cannot say
 * what a disk holds. With no profiles in code the record is the unowned rows.
 *
 * `exceptKey` leaves out the stored row with that key: the row a save is about
 * to replace must not be held against its own new content.
 */
export function templateDiskRecordFromRows(
  orgId: string | null,
  rows: readonly StoredRepoConfigRow[],
  codeProfiles: RepoConfigMap = DEFAULT_REPO_CONFIGS,
  exceptKey?: string,
): RepoConfigMap {
  const record: RepoConfigMap = { ...codeProfiles };
  for (const row of ofOrg(orgId, rows)) {
    if (row.workspaceId || row.key === exceptKey) continue;
    const parsed = parseStoredRepoSetupConfig(row.config);
    if (!parsed.ok) {
      log.warn(`[sandbox-repo-configs] stored config "${row.key}" is invalid and adds nothing to its template's record: ${parsed.error}`);
      continue;
    }
    record[Object.hasOwn(codeProfiles, row.key) ? `${row.key} (stored)` : row.key] = parsed.config;
  }
  return record;
}

/** templateDiskRecordFromRows over the org's rows as they are now. One read; callers load it once per request. */
export async function templateDiskRecord(orgId: string | null, exceptKey?: string): Promise<RepoConfigMap> {
  return templateDiskRecordFromRows(orgId, await orgRows(orgId), DEFAULT_REPO_CONFIGS, exceptKey);
}

/** The rows of `orgId`; none without an org. */
function ofOrg<T extends StoredRepoConfigRow>(orgId: string | null, rows: readonly T[]): T[] {
  return orgId ? rows.filter((row) => row.orgId === orgId) : [];
}

async function orgRows(orgId: string | null) {
  return orgId ? sandboxRepoConfigRepository.list(orgId) : [];
}

/**
 * parseRepoSetupConfig for a profile that is about to be SAVED. On top of the
 * shape:
 *  - no repo address may carry a login, a query or a fragment, and each must
 *    be the plain clone address of one repository (not a web page link, no
 *    "%", "\", "." or ".." in it). The profile keeps the address as plain text
 *    and shows it to everyone who can see the profile, so a token must never
 *    be written there. The error names the field, never the address or any
 *    other text the profile's author wrote.
 *  - every address must be one that can go on a signed list (reducible to
 *    host/path), so a profile that could never be signed is refused when it is
 *    written and not later at sandbox creation.
 *  - the template rule (templateRuleProblem): the template's contents must be
 *    on record, and it must hold no code other than this profile's repos (the
 *    vault applies it again when it signs).
 * Both save routes use this. Stored rows are still read with
 * parseRepoSetupConfig, so nothing already saved disappears.
 *
 * `diskRecord` is what each template's disk holds (templateDiskRecord, loaded by
 * the caller once for the request, leaving out the row being replaced).
 * `ownerless` says the row being saved has no workspace owner. Such a profile
 * is itself part of the record, so its template is on record through it; it
 * still has to list everything the other ownerless profiles on that template
 * list. A workspace's own profile never puts a template on record.
 * `builtIns` are the code's profiles the org has (builtInsFor): a refusal that rests on one it
 * doesn't have says only that the template can't be used.
 */
export function parseRepoSetupConfigForSave(
  input: unknown,
  key: string,
  diskRecord: RepoConfigMap,
  ownerless = false,
  builtIns: RepoConfigMap = DEFAULT_REPO_CONFIGS,
): RepoConfigParseResult {
  const parsed = parseRepoSetupConfig(input);
  if (!parsed.ok) return parsed;
  const refuse = (field: string, problem: string): RepoConfigParseResult => ({
    ok: false,
    error: `${field} ${problem}; write the repository's plain clone address, with no login, query, fragment or web page path`,
  });
  const mainProblem = parsed.config.repoUrl ? repoAddressProblem(parsed.config.repoUrl) : null;
  if (mainProblem) return refuse("repoUrl", mainProblem);
  for (const [index, aux] of (parsed.config.auxRepos ?? []).entries()) {
    const problem = repoAddressProblem(aux.url);
    if (problem) return refuse(`auxRepos[${index}].url`, problem);
  }
  try {
    gitScopeReposForProfile(parsed.config);
    // the template rule: a sandbox must hold no code other than its profile's repos
    const record = ownerless ? { ...diskRecord, [`${key} (this save)`]: parsed.config } : diskRecord;
    const problemBy = (known: RepoConfigMap) => templateRuleProblem(known, parsed.config, key || parsed.config.slug);
    const templateProblem = problemBy(record);
    if (templateProblem) {
      const own = Object.fromEntries(Object.entries(record).filter(([k]) => !Object.hasOwn(DEFAULT_REPO_CONFIGS, k) || Object.hasOwn(builtIns, k)));
      return { ok: false, error: templateProblem === problemBy(own) ? templateProblem : `template "${parsed.config.template}" can't be used by this profile` };
    }
  } catch (err) {
    if (err instanceof GitScopeError) return { ok: false, error: err.message };
    throw err;
  }
  return parsed;
}

/**
 * parseRepoSetupConfig for a STORED row, with every repo address cleaned
 * (cleanRepoAddress): a login saved before the save check existed is dropped,
 * and a web page link is cut down to the repository it shows. Every reader of
 * stored rows goes through here (the runtime's profiles, the profile
 * lists shown to people and to agents), so none of them can forget to clean,
 * and an owner who opens such a profile gets an address the save check accepts.
 */
export function parseStoredRepoSetupConfig(input: unknown): RepoConfigParseResult {
  const parsed = parseRepoSetupConfig(input);
  if (!parsed.ok) return parsed;
  const { repoUrl, auxRepos, ...rest } = parsed.config;
  return {
    ok: true,
    config: {
      ...rest,
      ...(repoUrl !== undefined ? { repoUrl: cleanRepoAddress(repoUrl) } : {}),
      ...(auxRepos !== undefined ? { auxRepos: auxRepos.map((aux) => ({ ...aux, url: cleanRepoAddress(aux.url) })) } : {}),
    },
  };
}

export function repoConfigOverridesFromRows(orgId: string | null, rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  // a workspace's own row never stands in for a built-in, also one the org doesn't have
  return overridesOf(ofOrg(orgId, rows).filter((row) => !(row.workspaceId && Object.hasOwn(DEFAULT_REPO_CONFIGS, row.key))));
}

function overridesOf(rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  const overrides: RepoConfigOverride[] = [];
  for (const row of rows) {
    if (!row.enabled) {
      // the owner goes along: a workspace's own row must never switch a built-in off for its org
      overrides.push({ key: row.key, config: row.config as unknown as RepoSetupConfig, enabled: false, workspaceId: row.workspaceId });
      continue;
    }
    const parsed = parseStoredRepoSetupConfig(row.config);
    if (!parsed.ok) {
      log.warn(`[sandbox-repo-configs] skipping invalid stored config "${row.key}": ${parsed.error}`);
      continue;
    }
    overrides.push({ key: row.key, config: parsed.config, enabled: row.enabled, workspaceId: row.workspaceId });
  }
  return overrides;
}

export async function loadRepoConfigOverrides(orgId: string | null): Promise<RepoConfigOverride[]> {
  return repoConfigOverridesFromRows(orgId, await orgRows(orgId));
}

const CACHE_MS = 30_000;
const listed = new Map<string, { at: number; keys: ReadonlySet<string> }>();

/** The profile keys the data plane lists for the org. Not answering: none for now, and asked again next time. */
async function listedProfiles(orgId: string): Promise<ReadonlySet<string>> {
  const hit = listed.get(orgId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.keys;
  try {
    const entry = { at: Date.now(), keys: new Set((await orgSandboxProfiles(orgId)).map((p) => p.profile)) };
    listed.set(orgId, entry);
    return entry.keys;
  } catch (err) {
    log.warn(`[sandbox-repo-configs] the data plane's profiles of org ${orgId} are unavailable: ${errMsg(err)}`);
    return new Set();
  }
}

/** Drop the org's kept list: its admins changed it at the data plane (routes/devices.ts). */
export function forgetSandboxProfiles(orgId: string): void {
  listed.delete(orgId);
}

/** The code's built-ins `orgId` has: one that lists repos only while the data plane lists it for the org, any other always. */
export async function builtInsFor(orgId: string | null): Promise<RepoConfigMap> {
  return builtInsListed(orgId ? await listedProfiles(orgId) : new Set());
}

function builtInsListed(keys: ReadonlySet<string>): RepoConfigMap {
  return Object.fromEntries(Object.entries(DEFAULT_REPO_CONFIGS).filter(([key, profile]) => keys.has(key) || gitScopeReposForProfile(profile).length === 0));
}

/** A run's agent config without a `sandboxRepo` naming a built-in its org doesn't have, so the agent gets an ordinary sandbox. */
export async function withoutMissingPin(orgId: string, config: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { sandboxRepo, ...rest } = config;
  const key = typeof sandboxRepo === "string" ? sandboxRepo.trim() : "";
  if (!Object.hasOwn(DEFAULT_REPO_CONFIGS, key) || Object.hasOwn(await builtInsFor(orgId), key)) return config;
  return rest;
}

/**
 * Why the org can't add `target` ("<profile> <template> <repo>..."): it names no profile the org can have (a
 * built-in, or one of its workspaces' own), or not that profile's own template and repos.
 */
export async function sandboxProfileProblem(orgId: string, target: string): Promise<"unknown-profile" | "profile-mismatch" | undefined> {
  const key = target.split(" ")[0] ?? "";
  let profile = Object.hasOwn(DEFAULT_REPO_CONFIGS, key) ? DEFAULT_REPO_CONFIGS[key] : undefined;
  if (!profile) {
    const row = await sandboxRepoConfigRepository.find(orgId, key);
    const parsed = row?.workspaceId ? parseStoredRepoSetupConfig(row.config) : undefined;
    if (!parsed?.ok) return "unknown-profile";
    profile = parsed.config;
  }
  try {
    return target === [key, profile.template, ...gitScopeReposForProfile(profile)].join(" ") ? undefined : "profile-mismatch";
  } catch (err) {
    if (err instanceof GitScopeError) return "profile-mismatch";
    throw err;
  }
}

/** The effective profiles of `orgId` from rows already read (see loadEffectiveRepoConfigs for `workspaceId`). */
export async function effectiveRepoConfigsFromRows(
  orgId: string | null,
  rows: readonly StoredRepoConfigRow[],
  workspaceId?: string | null,
): Promise<RepoConfigMap> {
  const keys = orgId ? await listedProfiles(orgId) : new Set<string>();
  const effective = buildEffectiveRepoConfigs(repoConfigOverridesFromRows(orgId, rows), builtInsListed(keys), workspaceId);
  for (const [key, config] of Object.entries(effective)) {
    // a workspace's own profile pushes only the conversation's branches, whatever it names
    const { pushBranches: _named, ...rest } = config;
    if (config.workspaceId && keys.has(key)) effective[key] = { ...rest, listed: true };
  }
  return effective;
}

/**
 * The org's built-ins (builtInsFor) overlaid with its rows: its edits of built-ins, and its workspaces'
 * profiles. Omit workspaceId for every workspace of the org; null keeps built-ins only. No org:
 * the built-ins every org has.
 */
export async function loadEffectiveRepoConfigs(orgId: string | null, workspaceId?: string | null): Promise<RepoConfigMap> {
  return effectiveRepoConfigsFromRows(orgId, await orgRows(orgId), workspaceId);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** Same config regardless of key order: tells a stored copy of a built-in from a real edit. */
export function sameRepoConfig(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
