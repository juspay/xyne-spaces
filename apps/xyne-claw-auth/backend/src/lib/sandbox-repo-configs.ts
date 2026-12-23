import { z } from "zod";
import {
  DEFAULT_REPO_CONFIGS,
  GitScopeError,
  buildEffectiveRepoConfigs,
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
import { profileRows } from "./sandbox-profile-store.js";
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

/**
 * Branches named per repo (host/path), checked as push-branch patterns (xyne-claw-shared git-scope/push-branches.ts).
 * The vault signs none of them: a sandbox pushes an "rw" repo to claw/* only, and an "r" repo not at all.
 */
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
 * only that org's rows: its switch of a built-in and its workspaces' profiles are its own.
 */
export interface StoredRepoConfigRow {
  orgId: string;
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
 * What each template's disk holds for `orgId`, for the template rule. A template holds the repos of
 * every profile on record that names it. The one place that knows where that comes from; nothing
 * else reads the code's built-in list for the rule.
 *
 *  - the profiles that ship in code;
 *  - every APPROVED sandbox environment of the org (the vault's record, read from the data plane as a
 *    row: sandbox-profile-store.ts), switched on or off: switching it off does not empty a disk. Its
 *    builder was generated from the approved settings, so what its disk holds is known: the profile
 *    with the approved repositories (approvedConfig). It puts exactly one template on record, its own,
 *    the one derived from its name, and never through its live config. So:
 *     - an approved environment can be used, though it has a workspace owner;
 *     - a change that dropped one of those repositories would be refused, because the record still
 *       lists it and the disk still holds it;
 *     - it can never put another environment's template on record.
 */
export function templateDiskRecordFromRows(
  orgId: string | null,
  rows: readonly StoredRepoConfigRow[],
  codeProfiles: RepoConfigMap = DEFAULT_REPO_CONFIGS,
): RepoConfigMap {
  const record: RepoConfigMap = { ...codeProfiles };
  for (const row of ofOrg(orgId, rows)) {
    if (!row.approvedRequestId) continue;
    const approved = parseRepoSetupConfig(row.approvedConfig);
    if (approved.ok && approved.config.template === environmentTemplate(row.key)) {
      record[`${row.key} (approved request)`] = approved.config;
    } else {
      log.warn(`[sandbox-repo-configs] approved environment "${row.key}" has no usable approved record; its template is not on record`);
    }
  }
  return record;
}

/**
 * templateDiskRecordFromRows over the org's rows as they are now (all the vault's; profileRows refuses when the data
 * plane can't be asked). One read; callers load it once per request.
 */
export async function templateDiskRecord(orgId: string | null): Promise<RepoConfigMap> {
  return templateDiskRecordFromRows(orgId, await profileRows(orgId));
}

/** The rows of `orgId`; none without an org. */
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
 *    vault checks a claim's list against its template's disk too, before it signs it).
 * Edit requests use this (sandbox-environment/profile-edits.ts).
 *
 * `diskRecord` is what each template's disk holds (templateDiskRecord, loaded by
 * the caller once for the request).
 */
export function parseRepoSetupConfigForSave(
  input: unknown,
  key: string,
  diskRecord: RepoConfigMap,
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
    const templateProblem = templateRuleProblem(diskRecord, parsed.config, key || parsed.config.slug);
    if (templateProblem) return { ok: false, error: templateProblem };
  } catch (err) {
    if (err instanceof GitScopeError) return { ok: false, error: err.message };
    throw err;
  }
  return parsed;
}

export function repoConfigOverridesFromRows(orgId: string | null, rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  return overridesOf(ofOrg(orgId, rows));
}

function overridesOf(rows: readonly StoredRepoConfigRow[]): RepoConfigOverride[] {
  const overrides: RepoConfigOverride[] = [];
  for (const row of rows) {
    if (!row.enabled) {
      // the owner goes along: a workspace's own row never switches a built-in off for its org
      overrides.push({ key: row.key, config: row.config as unknown as RepoSetupConfig, enabled: false, workspaceId: row.workspaceId });
      continue;
    }
    const parsed = parseRepoSetupConfig(row.config);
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
 * The code's built-ins, without those the org switched off, and the org's workspaces' profiles.
 * Omit workspaceId for every workspace of the org; null keeps built-ins only. No org: the code's
 * built-ins only.
 */
export async function loadEffectiveRepoConfigs(orgId: string | null, workspaceId?: string | null): Promise<RepoConfigMap> {
  return effectiveRepoConfigsFromRows(orgId, await profileRows(orgId), workspaceId);
}

