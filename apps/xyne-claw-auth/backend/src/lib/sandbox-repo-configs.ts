import { z } from "zod";
import {
  DEFAULT_REPO_CONFIGS,
  GitScopeError,
  buildEffectiveRepoConfigs,
  cleanRepoAddress,
  gitScopeReposForProfile,
  repoAddressProblem,
  templateRuleProblem,
  type RepoConfigMap,
  type RepoConfigOverride,
  type RepoSetupConfig,
} from "xyne-claw-shared";
import { sandboxRepoConfigRepository } from "../repositories/index.js";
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

/** The part of a stored row the profile functions below read. */
export interface StoredRepoConfigRow {
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string | null;
  /** Set only by the approval of a sandbox environment request, together with approvedConfig. */
  approvedRequestId?: string | null;
  /** The profile as it was approved: what that environment's builder puts on its disk. No save ever writes it. */
  approvedConfig?: unknown;
}

/** The template of a generated sandbox environment. Derived from its name, never typed: the one tie between the two. */
export function generatedEnvironmentTemplate(key: string): string {
  return `${key}-workspace-template`;
}

/**
 * What each template's disk holds, for the template rule: the profiles that
 * have NO workspace owner. A template holds the repos of every such profile
 * that names it. The one place that knows where that comes from; the save
 * check and the list signer both take their record from here, so they cannot
 * disagree, and nothing else reads the code's built-in list for the rule.
 *
 *  - the profiles that ship in code, while that file has any;
 *  - every stored row with no workspace owner (an admin's), switched on or
 *    off: switching a profile off does not empty a disk;
 *  - a stored row that carries the key of a code profile is kept NEXT TO it,
 *    not instead of it, so a row can never make the record smaller.
 * A workspace's own row is never part of the record: a workspace cannot say
 * what a disk holds. With no profiles in code the record is the unowned rows.
 *
 * One more source: a row written by the APPROVAL of a sandbox environment
 * request. Its builder was generated from the approved settings, so what its
 * disk holds is known: the profile as approved (approvedConfig, which no save
 * can write). Such a row puts exactly one template on record, its own, the
 * one derived from its name, and never through its live config. So:
 *  - an approved environment can be signed for, though it has a workspace owner;
 *  - a later save that drops a repository from it is refused, because the
 *    record still lists that repository and the disk still holds it;
 *  - it can never put another environment's template on record.
 *
 * `exceptKey` leaves out the stored row with that key: the row a save is about
 * to replace must not be held against its own new content.
 */
export function templateDiskRecordFromRows(
  rows: readonly StoredRepoConfigRow[],
  codeProfiles: RepoConfigMap = DEFAULT_REPO_CONFIGS,
  exceptKey?: string,
): RepoConfigMap {
  const record: RepoConfigMap = { ...codeProfiles };
  for (const row of rows) {
    if (row.approvedRequestId) {
      // not left out for `exceptKey`: a save of this row is held against what was approved
      const approved = parseStoredRepoSetupConfig(row.approvedConfig);
      if (approved.ok && approved.config.template === generatedEnvironmentTemplate(row.key)) {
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

/** templateDiskRecordFromRows over the table as it is now. One read; callers load it once per request. */
export async function templateDiskRecord(exceptKey?: string): Promise<RepoConfigMap> {
  return templateDiskRecordFromRows(await sandboxRepoConfigRepository.list(), DEFAULT_REPO_CONFIGS, exceptKey);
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
 *  - every address must be one the signer can put on a list (reducible to
 *    host/path), so a profile that could never be signed is refused when it is
 *    written and not later at sandbox creation.
 *  - the template rule (templateRuleProblem): the template's contents must be
 *    on record, and it must hold no code other than this profile's repos (the
 *    signer repeats it, with the same function, for rows saved before the rule).
 * Both save routes use this. Stored rows are still read with
 * parseRepoSetupConfig, so nothing already saved disappears.
 *
 * `diskRecord` is what each template's disk holds (templateDiskRecord, loaded by
 * the caller once for the request, leaving out the row being replaced).
 * `ownerless` says the row being saved has no workspace owner. Such a profile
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

export function repoConfigOverridesFromRows(rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  const overrides: RepoConfigOverride[] = [];
  for (const row of rows) {
    if (!row.enabled) {
      // the owner goes along: a workspace's own row must never switch a built-in off for everyone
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

export async function loadRepoConfigOverrides(): Promise<RepoConfigOverride[]> {
  return repoConfigOverridesFromRows(await sandboxRepoConfigRepository.list());
}

/** The effective profiles from rows already read (see loadEffectiveRepoConfigs for `workspaceId`). */
export function effectiveRepoConfigsFromRows(rows: readonly StoredRepoConfigRow[], workspaceId?: string | null): RepoConfigMap {
  return buildEffectiveRepoConfigs(repoConfigOverridesFromRows(rows), DEFAULT_REPO_CONFIGS, workspaceId);
}

/** Omit workspaceId for every workspace's profiles (the claw runtime cache); null keeps built-ins only. */
export async function loadEffectiveRepoConfigs(workspaceId?: string | null): Promise<RepoConfigMap> {
  return effectiveRepoConfigsFromRows(await sandboxRepoConfigRepository.list(), workspaceId);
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
 * Why a save must not change this stored row's settings, or null. A row
 * written by the approval of a sandbox environment request describes a disk
 * and deploy files that were built from exactly those settings, and that two
 * people looked at. It can be switched off or deleted; other settings are a
 * new environment under a new name. Both save routes call this.
 */
export function generatedRowChangeProblem(row: Pick<StoredRepoConfigRow, "key" | "config" | "approvedRequestId"> | null | undefined, next: unknown): string | null {
  if (!row?.approvedRequestId) return null;
  // compared as the save would store it, so a config sent back untouched is never taken for a change
  const parsed = parseRepoSetupConfig(next);
  if (sameRepoConfig(row.config, parsed.ok ? parsed.config : next)) return null;
  return (
    `"${row.key}" was generated from an approved request, so its settings cannot be changed here: its disk and its deploy files were built from them. ` +
    "It can be switched off or deleted. For other settings, request a new environment under a new name."
  );
}
