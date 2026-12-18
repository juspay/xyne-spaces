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
import { environmentTemplate } from "xyne-claw-shared/sandbox-env/environment-approval";
import type { SandboxProfileSwitch } from "./data-plane.js";
import { conflict } from "./http.js";
import { loadEveryOrgsProfiles, profileRows, setProfileEnabled, type ProfileRow } from "./sandbox-profile-store.js";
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

export const setupStepSchema = z.discriminatedUnion("type", [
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

/** Branches a sandbox may push, by repo (host/path); left out = claw/* only (xyne-claw-shared git-scope/push-branches.ts). */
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
    // Ownership lives on the row; a pasted or stored workspaceId must not re-scope the profile.
    const { workspaceId: _ignored, ...config } = parsed.data;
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
  /** Set only by the approval of a sandbox environment request, together with approvedConfig. */
  approvedRequestId?: string | null;
  /** The profile with the repositories it was approved with: what that environment's builder puts on its disk. A repository added later is not in it. */
  approvedConfig?: unknown;
}

/**
 * What each template's disk holds for `orgId`, for the template rule: the profiles that
 * have NO workspace owner. A template holds the repos of every such profile
 * that names it. The one place that knows where that comes from; the save
 * check and the list signer both take their record from here, so they cannot
 * disagree, and nothing else reads the code's built-in list for the rule.
 *
 *  - the profiles that ship in code, while that file has any;
 *  - every row of the org with no workspace owner (its admin's), switched on or
 *    off: switching a profile off does not empty a disk;
 *  - a stored row that carries the key of a code profile is kept NEXT TO it,
 *    not instead of it, so a row can never make the record smaller.
 * A workspace's own row is never part of the record: a workspace cannot say
 * what a disk holds. With no profiles in code the record is the unowned rows.
 *
 * One more source: an APPROVED sandbox environment (the vault's record, read
 * from the data plane as a row: sandbox-profile-store.ts). Its builder was
 * generated from the approved settings, so what its disk holds is known: the
 * profile with the approved repositories (approvedConfig). Such a row puts exactly one template on record, its own, the
 * one derived from its name, and never through its live config. So:
 *  - an approved environment can be signed for, though it has a workspace owner;
 *  - a change that dropped one of those repositories would be refused, because
 *    the record still lists it and the disk still holds it;
 *  - it can never put another environment's template on record.
 *
 * `exceptKey` leaves out the stored row with that key: the row a change is about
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
    if (row.approvedRequestId) {
      // not left out for `exceptKey`: a change of this row is held against what was approved
      const approved = parseStoredRepoSetupConfig(row.approvedConfig);
      if (approved.ok && approved.config.template === environmentTemplate(row.key)) {
        record[`${row.key} (approved request)`] = approved.config;
      } else {
        log.warn(`[sandbox-repo-configs] approved environment "${row.key}" has no usable approved record; its template is not on record`);
      }
      continue;
    }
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

/**
 * templateDiskRecordFromRows over the org's rows as they are now: its stored rows and its approved environments (all
 * the vault's; profileRows refuses when the data plane can't be asked). One read; callers load it once per request.
 */
export async function templateDiskRecord(orgId: string | null, exceptKey?: string): Promise<RepoConfigMap> {
  return templateDiskRecordFromRows(orgId, await profileRows(orgId), DEFAULT_REPO_CONFIGS, exceptKey);
}

/** The rows of `orgId`; none without an org (a row with no org is never read). */
function ofOrg<T extends StoredRepoConfigRow>(orgId: string | null, rows: readonly T[]): T[] {
  return orgId ? rows.filter((row) => row.orgId === orgId) : [];
}

/**
 * parseRepoSetupConfig for a profile as an edit request would leave it. On top of the
 * shape:
 *  - no repo address may carry a login, a query or a fragment, and each must
 *    be the plain clone address of one repository (not a web page link, no
 *    "%", "\", "." or ".." in it). The profile keeps the address as plain text
 *    and shows it to everyone who can see the profile, so a token must never
 *    be written there. The error names the field, never the address or any
 *    other text the profile's author wrote.
 *  - every address must be one the signer can put on a list (reducible to
 *    host/path), so a profile that could never be signed is refused when it is
 *    written and not later at sandbox creation.
 *  - the template rule (templateRuleProblem): the template's contents must be
 *    on record, and it must hold no code other than this profile's repos (the
 *    signer repeats it, with the same function, for rows saved before the rule).
 * Edit requests use this (sandbox-environment/profile-edits.ts). Stored rows are still read with
 * parseRepoSetupConfig, so nothing already saved disappears.
 *
 * `diskRecord` is what each template's disk holds (templateDiskRecord, loaded by
 * the caller once for the request, leaving out the row being replaced).
 * `ownerless` says the row will have no workspace owner. Such a profile
 * is itself part of the record, so its template is on record through it; it
 * still has to list everything the other ownerless profiles on that template
 * list. A workspace's own profile never puts a template on record.
 */
export function parseRepoSetupConfigForSave(
  input: unknown,
  key: string,
  diskRecord: RepoConfigMap,
  ownerless = false,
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
    const templateProblem = templateRuleProblem(record, parsed.config, key || parsed.config.slug);
    if (templateProblem) return { ok: false, error: templateProblem };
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
 * stored rows goes through here (the runtime's cache, the signer, the profile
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

/**
 * A stored config with its repo addresses cleaned and nothing else looked at: what a change of a profile starts from
 * (profile-edits.ts), and what the admin page shows, also of a config that no longer reads. What isn't text stays.
 */
export function withCleanAddresses(config: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const clean = (holder: Readonly<Record<string, unknown>>, field: string): Record<string, unknown> => (typeof holder[field] === "string" ? { ...holder, [field]: cleanRepoAddress(holder[field]) } : { ...holder });
  const cleaned = clean(config, "repoUrl");
  const aux = cleaned["auxRepos"];
  if (!Array.isArray(aux)) return cleaned;
  return { ...cleaned, auxRepos: aux.map((entry: unknown) => (entry && typeof entry === "object" && !Array.isArray(entry) ? clean(entry as Record<string, unknown>, "url") : entry)) };
}

export function repoConfigOverridesFromRows(orgId: string | null, rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  return overridesOf(ofOrg(orgId, rows));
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
  return repoConfigOverridesFromRows(orgId, await profileRows(orgId));
}

/** The effective profiles of `orgId` from rows already read (see loadEffectiveRepoConfigs for `workspaceId`). */
export function effectiveRepoConfigsFromRows(
  orgId: string | null,
  rows: readonly StoredRepoConfigRow[],
  workspaceId?: string | null,
): RepoConfigMap {
  return buildEffectiveRepoConfigs(repoConfigOverridesFromRows(orgId, rows), DEFAULT_REPO_CONFIGS, workspaceId);
}

/**
 * The code's built-ins overlaid with the org's rows: its edits of built-ins, and its workspaces'
 * profiles. Omit workspaceId for every workspace of the org; null keeps built-ins only. No org:
 * the code's built-ins only.
 */
export async function loadEffectiveRepoConfigs(orgId: string | null, workspaceId?: string | null): Promise<RepoConfigMap> {
  return effectiveRepoConfigsFromRows(orgId, await profileRows(orgId), workspaceId);
}

/**
 * The claw runtime's cache: the code's built-ins plus every org's workspace profiles, each stamped
 * with its workspace (the runtime keeps a run's own). An org's edit of a built-in is not in it: one
 * map cannot hold a different version per org, so those apply where claw-auth decides per org.
 */
export async function loadRuntimeRepoConfigs(): Promise<RepoConfigMap> {
  const rows = (await loadEveryOrgsProfiles()).rows.filter((row) => row.orgId && row.workspaceId);
  return buildEffectiveRepoConfigs(overridesOf(rows), DEFAULT_REPO_CONFIGS);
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

/**
 * Whether turning this profile on is done by resetting it: a built-in that is off with an unedited copy of it stored
 * (older versions saved one at every switch). Only turned on, that copy would stay in front of later code updates, and
 * dropping it is a reset, with a passkey for that. The lists tell the pages, which ask for the right one.
 */
export function resetTurnsOn(key: string, row: ProfileRow | undefined): boolean {
  return Object.hasOwn(DEFAULT_REPO_CONFIGS, key) && row !== undefined && !row.enabled && !row.workspaceId && !row.offMark && !row.generated && sameRepoConfig(row.config, DEFAULT_REPO_CONFIGS[key]);
}

/**
 * Switches a profile on or off: hand-made, generated and built-in alike. `row` is the profile's row as just read, when
 * it has one. The vault keeps no row for a built-in that is on, so read the profile again for what it is now.
 */
export async function switchProfile(input: SandboxProfileSwitch & { row: ProfileRow | undefined }): Promise<{ key: string; enabled: boolean }> {
  const { row, ...to } = input;
  const { key } = to;
  // A workspace's own row saved under this key before it became a built-in. It is ignored everywhere, and so would
  // its switch be, so say so instead.
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, key) && row?.workspaceId) {
    throw conflict(
      `built-in sandbox profile "${key}" cannot be switched while an older workspace profile holds its key; reset the built-in first (in Spaces, Environments), which removes the old row`,
      "sandbox_profile_key_held",
    );
  }
  if (to.enabled && resetTurnsOn(key, row)) {
    throw conflict(`built-in sandbox profile "${key}" has an old copy of itself stored, so it is turned on by resetting it. Reload the page, then try again`, "sandbox_profile_unedited_copy");
  }
  return setProfileEnabled(to);
}
