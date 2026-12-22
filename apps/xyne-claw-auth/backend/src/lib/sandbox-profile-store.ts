/**
 *
 * Human explanation of this file :
 *
 * the one place claw-auth reads and writes sandbox profiles. Every profile row is the vault's (its
 * sandbox_repo_configs); claw-auth owns no profile table and keeps no copy. A row is one of two things:
 *
 *   a generated environment  -> made by an approved request, for one workspace; its config is what was approved, with
 *                               the approved changes since
 *   a built-in's off mark    -> an empty config, no workspace: that built-in is switched off for its org
 *
 * Any other row is never used: its name stays taken, it is off, and only its key is logged. claw-auth asks the data
 * plane:
 *
 *   loadProfiles(orgId)        -> one Claw org's rows, and the generated environments among them; ONE read. No org: none
 *   profileRows(orgId) / approvedEnvironments(orgId)
 *   loadEveryOrgsProfiles()    -> every org's. Only for what is shared by all of them: whether a name, a template or
 *                                  a proxy port is taken in the cluster. Nothing read here is shown to a person or
 *                                  used for a run (a run gets its own org's and workspace's: /internal/sandbox-repos)
 *   approvedEnvironmentFiles(who, requestId) -> a generated environment's deploy files, with an admin's passkey, which
 *                                  the data plane checks in that call
 *   setProfileEnabled / resetProfile -> the only writes that need no request: on and off, and a built-in back to its
 *                                  version in code; each one data plane call. On, off and reset each need an
 *                                  approver's passkey, checked by the data plane in that call. A profile's config changes
 *                                  only with an approved request (sandbox-environment/profile-edits.ts)
 *
 * A profile belongs to one Claw org, as an agent or a member does: no other org sees it, changes it or runs it. A
 * built-in's row is one org's switch of it, and counts for that org only.
 *
 * Every reader goes through here: a run's list, Spaces' list, the admin page, the template rule, name and
 * proxy-port reservation, and a generated environment's files and verify. Built-in profiles come from code, merged
 * with these rows as effectiveRepoConfigsFromRows does. A generated environment's config
 * also holds claw-auth's own record of its approval (sandbox-environment/approved-record.ts); it is taken out here, so
 * no reader and no run gets it as part of the profile. A change of a profile needs the config exactly as the vault
 * keeps it, that member included: loadProfiles gives it apart from the rows, as `stored`.
 *
 * Fails closed: when the data plane can't be reached, or answers anything unexpected, every read here throws (502),
 * so no caller can take it for "no such profile" or "that name is free"; a write that fails changes nothing. A row the
 * vault lists as invalid keeps its name taken and is switched off here: the vault gives no claim a bundle for it.
 */
import type { OrgTokenHashes, SandboxEnvApprovalRepo } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { createHash } from "node:crypto";
import { DEFAULT_REPO_CONFIGS, GitScopeError, gitScopeReposForProfile, repoAddressProblem } from "xyne-claw-shared";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import { HttpError } from "./http.js";
import { dataPlaneRefusal } from "./sandbox-environment/data-plane-refusal.js";
import { splitApprovedConfig, type ApprovedFileSummary } from "./sandbox-environment/approved-record.js";
import {
  DataPlaneError,
  listSandboxProfiles,
  resetSandboxProfile,
  sandboxEnvironmentFiles,
  setSandboxProfileEnabled,
  type AdminPasskeyProof,
  type InvalidProfileListing,
  type SandboxActor,
  type SandboxProfileListing,
  type SandboxProfileSwitch,
} from "./data-plane.js";
import { createLogger } from "../logger.js";

const log = createLogger("sandbox-profile-store");

/** A profile row as every reader sees it. `approvedRequestId` / `approvedConfig` are set for a generated environment only. */
export interface ProfileRow {
  /** The Claw org it belongs to. */
  orgId: string;
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
  updatedByUserId: string | null;
  approvedRequestId: string | null;
  /** The profile with only the repositories its builder put on its disk: those it was approved with, never one added later. */
  approvedConfig: unknown;
  filesFingerprint: string | null;
  createdAt: Date;
  updatedAt: Date;
  generated: boolean;
  /** Not a row that can be: the vault says it doesn't check, or it is neither an environment nor an off mark. Never used. */
  invalid: boolean;
  /** The row only says that a built-in is switched off (an empty config); `config` is the built-in's. */
  offMark: boolean;
}

/** What a generated environment was approved with. Nothing in it is secret. */
export interface ApprovedEnvironmentRecord {
  orgId: string;
  /** The approval's request id: the id the vault's signed settings and files are bound to. */
  id: string;
  key: string;
  workspaceId: string;
  enabled: boolean;
  /** The profile its runs read (without claw-auth's record of the approval). */
  config: unknown;
  /** The request's settings as they were approved; null when the vault's row has no such record. */
  fields: Record<string, unknown> | null;
  /** Its files' names, sizes and checksums; null when the vault's row has no such record. */
  files: ApprovedFileSummary[] | null;
  /** What its sandboxes may use: the settings the vault keeps, and the repositories added to its profile since. */
  repos: string[];
  /**
   * The signed list its approval gave, as the vault keeps it in the settings: each approved repository's access, and its
   * branches when the request named some. A change since is in the config (`repoAccess`, profile-edits.ts).
   */
  approvedRepos: SandboxEnvApprovalRepo[];
  orgTokens: OrgTokenHashes;
  filesFingerprint: string;
  requestedByUserId: string;
  approvedByUserId: string;
  approvedAt: Date;
  updatedAt: Date;
}

function failed(what: string, err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  const reason = err instanceof DataPlaneError ? `${err.status}` : "unreachable";
  return new HttpError(502, `${what}: the data plane could not be asked (${reason}); refused`);
}

/** A row that is never used: its name stays taken, and it is off. */
function invalidRow({ clawOrg, key }: Pick<InvalidProfileListing, "clawOrg" | "key">): ProfileRow {
  return {
    orgId: clawOrg,
    key,
    config: {},
    enabled: false,
    workspaceId: null,
    createdByUserId: null,
    updatedByUserId: null,
    approvedRequestId: null,
    approvedConfig: null,
    filesFingerprint: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    generated: false,
    invalid: true,
    offMark: false,
  };
}

/** A profile's extra repositories, each with its place on a signed list (host/path); null for an address that has none. */
function auxReposOf(config: unknown): Array<{ entry: unknown; repo: string | null }> {
  const aux = config && typeof config === "object" && "auxRepos" in config ? config.auxRepos : null;
  if (!Array.isArray(aux)) return [];
  return aux.map((entry: unknown) => {
    const url = entry && typeof entry === "object" && "url" in entry ? entry.url : null;
    if (typeof url !== "string") return { entry, repo: null };
    try {
      return { entry, repo: gitScopeReposForProfile({ repoUrl: url })[0] ?? null };
    } catch (err) {
      if (err instanceof GitScopeError) return { entry, repo: null };
      throw err;
    }
  });
}

/** A generated environment's profile without the repositories added after its approval: what its disk holds. */
function asBuilt(config: unknown, approvedRepos: readonly string[]): unknown {
  const aux = auxReposOf(config);
  if (aux.length === 0) return config;
  const { auxRepos: _all, ...rest } = config as Record<string, unknown>;
  const built = aux.filter(({ repo }) => repo !== null && approvedRepos.includes(repo)).map(({ entry }) => entry);
  return built.length > 0 ? { ...rest, auxRepos: built } : rest;
}

const approvedReposOf = (listing: SandboxProfileListing): string[] => (listing.settings?.repos ?? []).map((entry) => entry.repo);

/** A built-in's row that says it is switched off, and nothing else. */
const isOffMark = (listing: SandboxProfileListing): boolean =>
  !listing.generated && !listing.enabled && !listing.workspaceId && Object.keys(listing.config).length === 0 && Object.hasOwn(DEFAULT_REPO_CONFIGS, listing.key);

/** An approved environment: never under a built-in's key, and every repository address a plain clone address (no login). */
function isEnvironment(listing: SandboxProfileListing): boolean {
  const { repoUrl, auxRepos } = listing.config;
  const urls = [...(repoUrl === undefined ? [] : [repoUrl]), ...(Array.isArray(auxRepos) ? auxRepos.map((entry: unknown) => (entry as { url?: unknown } | null)?.url) : [])];
  return listing.generated && !Object.hasOwn(DEFAULT_REPO_CONFIGS, listing.key) && urls.every((url) => typeof url === "string" && repoAddressProblem(url) === null);
}

function asRow(listing: SandboxProfileListing): ProfileRow {
  const offMark = isOffMark(listing);
  const config = offMark ? DEFAULT_REPO_CONFIGS[listing.key] : splitApprovedConfig(listing.config).config;
  return {
    orgId: listing.clawOrg,
    key: listing.key,
    config,
    enabled: listing.enabled,
    workspaceId: listing.workspaceId,
    createdByUserId: listing.createdBy,
    updatedByUserId: listing.updatedBy,
    approvedRequestId: listing.generated ? listing.requestId! : null,
    approvedConfig: listing.generated ? asBuilt(config, approvedReposOf(listing)) : null,
    filesFingerprint: listing.generated ? listing.filesFingerprint! : null,
    createdAt: listing.createdAt,
    updatedAt: listing.updatedAt,
    generated: listing.generated,
    invalid: false,
    offMark,
  };
}

function asEnvironment(listing: SandboxProfileListing): ApprovedEnvironmentRecord {
  const { config, record } = splitApprovedConfig(listing.config);
  // the listing's parse made sure a generated row has all of these
  return {
    orgId: listing.clawOrg,
    id: listing.requestId!,
    key: listing.key,
    workspaceId: listing.workspaceId!,
    enabled: listing.enabled,
    config,
    fields: record?.fields ?? null,
    files: record?.files ?? null,
    repos: [...new Set([...approvedReposOf(listing), ...auxReposOf(config).flatMap(({ repo }) => repo ?? [])])],
    approvedRepos: (listing.settings?.repos ?? []).map(({ repo, access, push }) => ({ repo, access, ...(push ? { push: [...push] } : {}) })),
    orgTokens: listing.settings!.orgTokens ?? {},
    filesFingerprint: listing.filesFingerprint!,
    requestedByUserId: listing.requestedBy!,
    approvedByUserId: listing.approvedBy!,
    approvedAt: listing.approvedAt!,
    updatedAt: listing.updatedAt,
  };
}

/** Profiles as the vault has them now. */
export interface Profiles {
  rows: ProfileRow[];
  environments: ApprovedEnvironmentRecord[];
}

/** One org's profiles. */
export interface OrgProfiles extends Profiles {
  /**
   * Each environment's config exactly as the vault keeps it, by key: only for a change of that profile, which is made
   * from it and names its hash. Never for a reader or a run: it holds claw-auth's record of the approval too.
   */
  stored: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

type Listing = SandboxProfileListing | InvalidProfileListing;

/** Every org's rows: the only read. */
async function listed(): Promise<Listing[]> {
  try {
    return await listSandboxProfiles();
  } catch (err) {
    throw failed("sandbox profiles", err);
  }
}

const environmentsOf = (listings: readonly Listing[]): SandboxProfileListing[] => listings.flatMap((listing) => (!("recordInvalid" in listing) && isEnvironment(listing) ? [listing] : []));

const profilesOf = (listings: readonly Listing[]): Profiles => ({
  rows: listings
    .map((listing) => {
      if (!("recordInvalid" in listing) && (isOffMark(listing) || isEnvironment(listing))) return asRow(listing);
      log.warn(`[sandbox-profile-store] the row "${listing.key}" is neither an approved environment nor a built-in's off mark; it is not used`);
      return invalidRow(listing);
    })
    .sort((a, b) => a.key.localeCompare(b.key)),
  environments: environmentsOf(listings).map(asEnvironment),
});

/** `orgId`'s profiles and no other org's; none without an org. */
export async function loadProfiles(orgId: string | null): Promise<OrgProfiles> {
  if (!orgId) return { rows: [], environments: [], stored: new Map() };
  const own = (await listed()).filter((listing) => listing.clawOrg === orgId);
  return { ...profilesOf(own), stored: new Map(environmentsOf(own).map((listing) => [listing.key, listing.config] as const)) };
}

/** Every org's profiles: for the names, templates and ports taken in the cluster, and nothing else. */
export const loadEveryOrgsProfiles = async (): Promise<Profiles> => profilesOf(await listed());

export async function profileRows(orgId: string | null): Promise<ProfileRow[]> {
  return (await loadProfiles(orgId)).rows;
}

export async function approvedEnvironments(orgId: string | null): Promise<ApprovedEnvironmentRecord[]> {
  return (await loadProfiles(orgId)).environments;
}

export interface EnvironmentFile {
  path: string;
  content: string;
  sha256: string;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * A generated environment's deploy files, by its request id, for the admin whose passkey says so: claw-auth hands the
 * proof on and the data plane checks it in this call. The files must be the ones their fingerprint names.
 */
export async function approvedEnvironmentFiles(who: { actor: SandboxActor; passkey: AdminPasskeyProof }, requestId: string): Promise<{ key: string; files: EnvironmentFile[]; filesFingerprint: string }> {
  let reply: Awaited<ReturnType<typeof sandboxEnvironmentFiles>>;
  try {
    reply = await sandboxEnvironmentFiles({ ...who, requestId });
  } catch (err) {
    if (err instanceof DataPlaneError && err.status === 404) throw new HttpError(404, "This request has no files: only an approved request does");
    throw dataPlaneRefusal("the environment's files", err) ?? failed("the environment's files", err);
  }
  if (sha256Hex(canonicalJson(reply.files)) !== reply.filesFingerprint) throw new HttpError(502, "The environment's files are not the ones their fingerprint names; refused");
  return {
    key: reply.key,
    files: Object.entries(reply.files).map(([path, content]) => ({ path, content, sha256: sha256Hex(content) })),
    filesFingerprint: reply.filesFingerprint,
  };
}

/** A write's refusal as the admin or Spaces sees it; anything else, that it failed. */
const refusedWrite = (what: string, err: unknown): HttpError => dataPlaneRefusal(what, err) ?? failed(what, err);

export async function setProfileEnabled(input: SandboxProfileSwitch): Promise<{ key: string; enabled: boolean }> {
  try {
    return await setSandboxProfileEnabled(input);
  } catch (err) {
    throw refusedWrite(`sandbox profile "${input.key}"`, err);
  }
}

/** A built-in's row dropped, so its version in code counts again: also when it was off. The vault refuses it for any other key. */
export async function resetProfile(input: { actor: SandboxActor; passkey: AdminPasskeyProof; key: string }): Promise<void> {
  try {
    await resetSandboxProfile(input);
  } catch (err) {
    throw refusedWrite(`sandbox profile "${input.key}"`, err);
  }
}
