import { createHash, randomUUID } from "node:crypto";
import { Prisma, type SandboxRepoConfigRequest } from "@prisma/client";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import { ApprovalShapeError, environmentApproval } from "xyne-claw-shared/sandbox-env/environment-approval";
import { environmentAskHash, profileEditAskHash } from "xyne-claw-shared/sandbox-env/asks";
import { isOrgTokenBox } from "xyne-claw-shared/sandbox-env/org-tokens";
import type { OrgTokenHashes, SandboxProfileEdit } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { editedConfig, profileChanges } from "xyne-claw-shared/sandbox-env/profile-changes";
import { isGatewayOrg } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { z } from "zod";
import {
  DEFAULT_REPO_CONFIGS,
  GitScopeError,
  isNoCodeTemplate,
  isSharedSandboxProfileKey,
  isTemplateOrCopy,
  rotatedTemplateNames,
  templateRuleProblem,
  type RepoConfigMap,
} from "xyne-claw-shared";
import { badRequest, conflict, notFound } from "../http.js";
import { sandboxRepoConfigRequestRepository } from "../../repositories/index.js";
import type { AuditLogEntry } from "../../repositories/auditLogRepository.js";
import { approvedEnvironmentFiles, approvedEnvironments, loadEveryOrgsProfiles, loadProfiles, type ApprovedEnvironmentRecord, type OrgProfiles } from "../sandbox-profile-store.js";
import { parseRepoSetupConfig, templateDiskRecord } from "../sandbox-repo-configs.js";
import { splitApprovedConfig, type ApprovedFileSummary } from "./approved-record.js";
import { checklistProblems } from "./checklist.js";
import { GenerationRefused, generateEnvironmentFiles, type GeneratedFile, type GeneratedSet, type OffDiskRepo } from "./generate.js";
import { clusterFor, orgsSetUpByHand, type OrgCluster, type SandboxEnvironmentPlatform } from "./platform.js";
import { githubVisibility } from "./repo-visibility.js";
import {
  MIXED_LIST_NOTE,
  diskPlan,
  environmentNames,
  gatewayHostProblem,
  offDiskFindings,
  offDiskWhy,
  parseEnvironmentSettings,
  prebuildsDisk,
  profileFromSettings,
  resolveRepos,
  type EnvironmentSettings,
  type OffDiskProblem,
  type OffDiskReason,
  type RepoVisibility,
} from "./settings.js";
import type { Approval } from "./signed-settings.js";
import { approvalWarnings, type ApprovalWarnings, type WarningSources } from "./approval-warnings.js";
import {
  configHash,
  editFields,
  editOffDiskProblems,
  editState,
  editVisibilityAsks,
  editableProfile,
  isEditRequest,
  needsNewEnvironment,
  profileChangesShape,
  repoListOf,
  type EditState,
  type EditableProfile,
  type ProfileChanges,
} from "./profile-edits.js";
import type { EnvironmentRepoAccess } from "xyne-claw-shared/sandbox-env/profile-changes";
import { onDataPlane } from "./data-plane-refusal.js";
import { neededOrgTokens, orgStates, orgTokenBoxHash, orgTokenProblems, orgsOf, replacement, replacementFields, sentHashes, savedRequest, type OrgTokenState } from "./org-tokens.js";
import {
  approveSandboxEnvironment,
  dropPendingRequest,
  editSandboxProfile,
  keepPendingOrgToken,
  keepSandboxAsk,
  listSandboxOrgTokens,
  replaceSandboxOrgToken,
  type AdminPasskeyProof,
  type SandboxActor,
  type SandboxOrgToken,
} from "../data-plane.js";
import { HttpError } from "../http.js";
import { workspaceOrgId } from "../workspace-org.js";
import { errMsg } from "../errors.js";
import { createLogger } from "../../logger.js";

const log = createLogger("sandbox-environment-requests");

/**
 * A sandbox environment request, from the form to the vault's record. claw-auth's table is a queue of waiting
 * requests only: a request leaves it when it is approved or rejected.
 *
 * Everything here is one Claw org's. The store is made for the signed-in admin and their org (requestStoreOf), so another
 * org's request is not found, listed, approved or rejected by anybody else, its git tokens are never counted, and a
 * request can be for a workspace of its own org only. A request, or a change of a profile, is sent only by a member of
 * its workspace, and approved only while that person is still one. Who is an admin of the org is checked by the routes
 * and by the data plane, from its own list: with the passkey, and for the org's git tokens and a request's ask and
 * tokens. The list of the org's git tokens is read for the signed-in admin, never for claw-auth itself, and only with
 * their passkey for reading it (sandbox-org-tokens-list on the org), which the request carries and the data plane takes
 * once: so a request reads it once at most, and only when it has a git org to look up. What every org shares is the
 * cluster: a name is taken once for all of them.
 *
 *   submit   → a pending row, saved first. Then what is asked for, signed by the device of the person who asks
 *              (claw-shared asks.ts), goes to the data plane in one call with the git org tokens that come with it
 *              (one for each org that has none, org-tokens.ts), each in a box only the git gateway can open: it
 *              approves nothing else, and nobody else as the one who asked, and keeps all of it for this request
 *              only, or none of it. The row says for which orgs, with each box's hash. When the data plane does not
 *              keep it, the row is deleted again (saveThenKeep)
 *   reject   → in one transaction the row is deleted, its audit entry (with
 *              the workspace and the reason) is written, and the data plane
 *              drops what it keeps for it, with the rejecting admin's passkey
 *              (sandbox-env-reject on the request's id). Refused once the data
 *              plane has an environment for the request
 *   prepare  → (prepareApproval) reads the settings from the row (never from
 *              the caller), checks them again, generates the deploy files and
 *              gives the admin's browser the whole approval: { settings,
 *              config, files, requestedBy }. Nothing is written. The browser
 *              hashes it into the passkey's target
 *   approve  → makes the same approval again, from the row, and in one
 *              transaction deletes the row, writes the audit entry and has the
 *              data plane approve it with the admin's passkey: the passkey must be for exactly this
 *              approval, and the vault keeps it. claw-auth writes no
 *              profile row and keeps none of it. Idempotent: a request whose
 *              environment the data plane already has is taken off the
 *              queue (its approval was cut short after the data plane's); with
 *              this approval's passkey, the same approval goes to the data
 *              plane again, which drops what it still keeps for the request
 *
 * An approved environment is read back from the data plane (sandbox-profile-store.ts), as a row of this shape with
 * status "approved": find and list use it. Its files' text comes only with an admin's passkey (download).
 *
 * A set of files is shown (preview) or saved (approval) only if it passes the
 * security checklist (checklist.ts).
 *
 * The files hold no key and name none. A builder clones with no login, so it puts on the disk only the public GitHub
 * repositories of the request, as GitHub answers when it is asked with no login (repo-visibility.ts). Every other one
 * (a private one, any Bitbucket one) is cloned by each sandbox when it starts, through the git gateway: the form and the
 * approval screen say so, and a request that would install packages for one, or run extra build commands in one, is
 * refused; so is a change of a profile that would install packages for one. While GitHub gives no answer, these are
 * answered 503, to try again. The same request, with the same answers from GitHub, gives the same files every time, so
 * what an approver reads in the preview is what is approved, byte for byte. All of that is for a request that pre-builds
 * a disk (settings.ts prebuildsDisk): one that does not has no builder, so GitHub is not asked, every repository is
 * cloned by each sandbox when it starts, and its install steps run there, for any repository.
 *
 * A request for a name that is taken (by any org; the refusal never says whose) is refused. A change that needs new
 * machine files is a new environment under a new name.
 *
 * A change that needs none (a profile's name, description, timeouts, boot steps, an added repository:
 * profile-edits.ts) is a request of its own (submitEdit), kept in the same queue under the profile's key,
 * one at a time, and approved by the same rules and in the same two steps: prepare gives the browser the whole edit,
 * approve has the data plane make it. It has no files. The audit entry is the record of what it changed.
 *
 * An approval can be cut short after the data plane's part: the vault has the environment, or the changed profile,
 * and the request still waits here, and the data plane may still keep its ask and token boxes (when it stopped before
 * it dropped them). prepare and approve both find that and take the request off the queue. approve, which carries the
 * approval's own passkey, first sends the same approval, or the same edit, again: the data plane answers it from the
 * vault's row and drops what it still keeps for the request. prepare carries no passkey, so it can't: what is left
 * then stays at the data plane (finishApproved).
 *
 * One git org's token is replaced by a request of its own (submitReplacement), kept in the same queue under the org's
 * name ("<host>/<org>", which no environment can have) and approved by the same rules: another admin, with their
 * passkey for exactly this request, org and token. It has no files and leaves no record here: the vault's list says which
 * version an org has and who approved it.
 *
 * A request takes no keys in the clear: the settings refuse a `credentials` field, and the body takes the fields and
 * git org tokens in their closed boxes only (requestBody). Nothing typed into the form may look like a secret
 * (settings.ts).
 */

/** A queue row, or an approved environment in its shape: then `files` is the files' names, sizes and checksums. */
export type RequestRow = SandboxRepoConfigRequest & { /** An approved one's, from the vault. */ orgTokens?: OrgTokenHashes };

/** What this module needs from storage, for one Claw org; the tests give it an in-memory one. */
export interface RequestStore extends WarningSources {
  /** The org every row this store reads and writes belongs to. */
  readonly clawOrg: string;
  /** The signed-in admin of that org (its org is `clawOrg`): who the data plane's list of the org's git tokens is read for. */
  readonly admin: SandboxActor;
  /** Whether this request carries the admin's passkey for reading that list (sandbox-org-tokens-list on the org). */
  readonly readsOrgTokens: boolean;
  /** A waiting request, or the approved environment a request made (from the data plane). */
  find(id: string): Promise<RequestRow | null>;
  /** Waiting requests and approved environments ("approved": the data plane's). */
  list(status?: string): Promise<RequestRow[]>;
  /** `id`: the one the person who asks signed for. */
  create(data: { id: string; key: string; workspaceId: string; fields: Prisma.InputJsonValue; requestedByUserId: string }): Promise<RequestRow>;
  /** A request just saved deleted again (its waiting row only), as the data plane did not keep what came with it. False when it was not there. */
  discard(id: string): Promise<boolean>;
  /** The org's waiting request under this name, or its approved environment of that name. */
  activeForKey(key: string): Promise<RequestRow | null>;
  /** The id of a waiting request under this name, whichever org asked. Only to say that a name is taken. */
  waitingInAnyOrg(key: string): Promise<string | null>;
  /** Whether the Spaces workspace with this id is one of the org's. */
  ownsWorkspace(workspaceId: string): Promise<boolean>;
  /** Whether the person is an active member of the Spaces workspace with this id. */
  isWorkspaceMember(workspaceId: string, userId: string): Promise<boolean>;
  /** The environment the data plane has for this request id, or null (sandbox-profile-store.ts). */
  approvedOf(id: string): Promise<RequestRow | null>;
  /**
   * The git orgs this Claw org has a token for in the vault (the data plane's list), read once for this request with the
   * admin's passkey it carries. 403 (admin-passkey-required) when it carries none; throws when it can't be read.
   */
  orgTokens(): Promise<SandboxOrgToken[]>;
  /** The row deleted and the audit entry written, then confirm (the data plane drops what it keeps for it). */
  reject(input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean>;
  /** The row deleted and the audit entry written, then confirm (the data plane's approval). */
  approve(input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean>;
  people(ids: string[]): Promise<Array<{ id: string; name: string; email: string }>>;
  /** Every org's profiles (stored rows and approved environments): the key and template of each. Only to say that a name is taken. */
  profilesOfEveryOrg(): Promise<Array<{ key: string; template: string | null }>>;
  /** What each template's disk holds (templateDiskRecord). */
  diskRecord(): Promise<RepoConfigMap>;
  /** The org's profiles as the vault has them now, to change one. Throws when they can't be read. */
  vaultProfiles(): Promise<OrgProfiles>;
  /** What GitHub says of these repositories (places on the signed list), asked with no login. Never throws. */
  repoVisibility(repos: readonly string[]): Promise<RepoVisibility>;
}

/** An approved environment as a request row: status "approved", the reviewer the approving admin. */
function approvedRow(environment: ApprovedEnvironmentRecord): RequestRow {
  return {
    id: environment.id,
    orgId: environment.orgId,
    key: environment.key,
    workspaceId: environment.workspaceId,
    fields: environment.fields as RequestRow["fields"],
    status: "approved",
    requestedByUserId: environment.requestedByUserId,
    reviewedByUserId: environment.approvedByUserId,
    reviewedAt: environment.approvedAt,
    reviewNote: null,
    files: environment.files as unknown as RequestRow["files"],
    filesFingerprint: environment.filesFingerprint,
    orgTokens: environment.orgTokens,
    createdAt: environment.approvedAt,
    updatedAt: environment.updatedAt,
  };
}

/** What a request that reads the org's list of git tokens without the admin's passkey for it is refused with. */
export const orgTokensPasskeyNeeded = (): HttpError =>
  new HttpError(403, "Confirm with your passkey to see which git orgs already have a token; nothing was changed", "admin-passkey-required");

/**
 * The requests, profiles and git tokens of the signed-in admin's Claw org. `orgTokensPasskey`: the admin's passkey for
 * reading the org's list of git tokens, as this request carries it; null when it carries none.
 */
export function requestStoreOf(admin: SandboxActor, orgTokensPasskey: AdminPasskeyProof | null = null): RequestStore {
  const clawOrg = admin.org;
  // the data plane takes the passkey once: read once, and the same answer for every caller of this request
  let tokens: Promise<SandboxOrgToken[]> | null = null;
  const queue = sandboxRepoConfigRequestRepository;
  const approvedWhere = async (wanted: (environment: ApprovedEnvironmentRecord) => boolean): Promise<RequestRow | null> => {
    const environment = (await approvedEnvironments(clawOrg)).find(wanted);
    return environment ? approvedRow(environment) : null;
  };
  return {
    clawOrg,
    admin,
    readsOrgTokens: orgTokensPasskey !== null,
    find: async (id) => (await queue.find(clawOrg, id)) ?? approvedWhere((environment) => environment.id === id),
    list: async (status) => {
      const waiting = status === "approved" ? [] : await queue.list(clawOrg, status);
      const approved = status === undefined || status === "approved" ? (await approvedEnvironments(clawOrg)).map(approvedRow) : [];
      return [...waiting, ...approved];
    },
    create: (data) => queue.create({ ...data, orgId: clawOrg }),
    discard: (id) => queue.discard(clawOrg, id),
    activeForKey: async (key) => (await queue.activeForKey(clawOrg, key)) ?? approvedWhere((environment) => environment.key === key),
    waitingInAnyOrg: queue.waitingInAnyOrg,
    ownsWorkspace: async (workspaceId) => (await workspaceOrgId(workspaceId)) === clawOrg,
    isWorkspaceMember: queue.isWorkspaceMember,
    approvedOf: (id) => approvedWhere((environment) => environment.id === id),
    orgTokens: async () => {
      if (!orgTokensPasskey) throw orgTokensPasskeyNeeded();
      tokens ??= onDataPlane("git org tokens", () => listSandboxOrgTokens({ actor: admin, passkey: orgTokensPasskey }));
      return tokens;
    },
    reject: (input, confirm) => queue.reject(clawOrg, input, confirm),
    approve: (input, confirm) => queue.approve(clawOrg, input, confirm),
    people: queue.people,
    profilesOfEveryOrg: async () =>
      (await loadEveryOrgsProfiles()).rows.map((row) => {
        const template = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? (row.config as Record<string, unknown>)["template"] : null;
        return { key: row.key, template: typeof template === "string" ? template : null };
      }),
    diskRecord: () => templateDiskRecord(clawOrg),
    vaultProfiles: () => loadProfiles(clawOrg),
    repoVisibility: (repos) => githubVisibility(repos),
    approvedInUse: async () =>
      (await approvedEnvironments(clawOrg)).map(({ repos, fields, requestedByUserId }) => ({ repos, image: typeof fields?.["image"] === "string" ? fields["image"] : null, requestedByUserId })),
    otherPending: (userId, exceptId) => queue.otherPending(clawOrg, userId, exceptId),
    workspacePlace: (workspaceId, userId) => queue.workspacePlace(clawOrg, workspaceId, userId),
  };
}

/** The data plane as an approval uses it; the tests give a stand-in. claw-auth calls no vault. */
export interface ApprovalPlane {
  /**
   * An environment approved (sandbox-env/approve), the body flat: the passkey is checked there for exactly this
   * approval, an approver who asked for it is refused there too, and the vault creates the row.
   */
  approve(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string } & Approval): Promise<void>;
  /**
   * What a person asks for, signed by their device, with every git org token they typed for it, in its box: kept for
   * this request only (sandbox-env/ask), all of it or none of it.
   */
  keepAsk(input: { actor: SandboxActor; environment: string; requestId: string; tokens: SentOrgToken[] } & SentAsk): Promise<void>;
  /** The one box of a request that only replaces an org's token, kept for this request only (sandbox-env/org-token). */
  keepToken(input: { actor: SandboxActor; environment: string | null; requestId: string } & SentOrgToken): Promise<void>;
  /** What is kept for this request dropped (sandbox-env/reject): its ask and its tokens. The passkey is checked there for this request. */
  dropPending(input: { actor: SandboxActor; passkey: AdminPasskeyProof; environment: string | null; requestId: string }): Promise<unknown>;
  /** A replace request approved (sandbox-org-tokens/replace): the passkey is checked there for this request, org and box. */
  replaceToken(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string; org: string }): Promise<{ version: number }>;
  /** A change of a profile approved (sandbox-env/profile-edit): the passkey is checked there for exactly this edit. */
  editProfile(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string } & SandboxProfileEdit): Promise<void>;
}

export const defaultApprovalPlane: ApprovalPlane = { approve: approveSandboxEnvironment, keepAsk: keepSandboxAsk, keepToken: keepPendingOrgToken, dropPending: dropPendingRequest, replaceToken: replaceSandboxOrgToken, editProfile: editSandboxProfile };

/** The queue's workspace for a request that belongs to none: a git org's token. */
const NO_WORKSPACE = "-";

/** The id a browser's device signed what it sends for: one of ours (a random UUID, POST /orgs), checked again to be unused. */
const REQUEST_ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "must be the id this was signed for");
/** What is asked for, as the browser of the person who asks worked it out (claw-shared asks.ts), and its device's signature. */
const SentAsk = z.strictObject({ hash: z.string().regex(/^[0-9a-f]{64}$/, "must be the hash of what is asked for"), deviceSignature: z.string().min(1).max(4096) });
export type SentAsk = z.infer<typeof SentAsk>;
/** One git org's token in the box the browser made for the git gateway, and its device's signature. claw-auth only hands it on. */
const SentOrgToken = z.strictObject({
  org: z.string().refine(isGatewayOrg, "must be <host>/<org>"),
  box: z.string().refine(isOrgTokenBox, "must be a box made for the git gateway"),
  deviceSignature: z.string().min(1).max(4096),
});
export type SentOrgToken = z.infer<typeof SentOrgToken>;
// fields is checked by submitRequest (settingsOrRefuse), which says what is missing
const requestBodyShape = z.strictObject({ fields: z.unknown().optional(), requestId: REQUEST_ID, ask: SentAsk, orgTokens: z.array(SentOrgToken).max(20).default([]) });
const replacementShape = SentOrgToken.extend({ requestId: REQUEST_ID });

function bodyOrRefuse<S extends z.ZodType>(shape: S, body: unknown): z.output<S> {
  const parsed = shape.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  throw badRequest(
    parsed.error.issues
      .map((issue) =>
        issue.code === "unrecognized_keys"
          ? `${[...issue.path, issue.keys.join(", ")].join(".")}: not part of a request; the only keys it takes are git org tokens, encrypted in the browser`
          : `${issue.path.join(".") || "request"}: ${issue.message}`,
      )
      .join("\n"),
  );
}

/**
 * The body of a new environment's request: { fields, requestId, ask }, and { orgTokens } when tokens come with it. Strict:
 * any other member (a key in the clear, or one from an older form) is refused by name, never read and never dropped
 * without a word.
 */
export const requestBody = (body: unknown): { fields?: unknown; requestId: string; ask: SentAsk; orgTokens: SentOrgToken[] } => bodyOrRefuse(requestBodyShape, body);

/** The body of a request that replaces one org's token: { org, requestId, box, deviceSignature }. */
export const replacementBody = (body: unknown): SentOrgToken & { requestId: string } => bodyOrRefuse(replacementShape, body);

/** A change of a profile as sent: from which config (`baseHash`), what changes, who asks, and the added repositories' git org tokens. */
const editShape = z.strictObject({
  baseHash: z.string().regex(/^[0-9a-f]{64}$/, "must be the hash of the profile this was made from"),
  changes: profileChangesShape,
  requestId: REQUEST_ID,
  ask: SentAsk,
  orgTokens: z.array(SentOrgToken).max(20).default([]),
});

/** The body of a request that changes a profile. A field that can't be changed is refused by name, with what to do instead. */
export function editBody(body: unknown): z.infer<typeof editShape> {
  const parsed = editShape.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const fixed = parsed.error.issues.flatMap((issue) => (issue.code === "unrecognized_keys" && issue.path.length === 1 && issue.path[0] === "changes" ? issue.keys.map((key) => needsNewEnvironment(`"${key}"`)) : []));
  if (fixed.length > 0) throw badRequest(fixed.join("\n"), "needs-new-environment");
  return bodyOrRefuse(editShape, body);
}

export interface Person {
  id: string;
  name: string | null;
  email: string | null;
}

export interface RequestView {
  id: string;
  /** "environment"; "org-token": a request that only replaces one git org's token; "profile-edit": a change of a profile. */
  kind: "environment" | "org-token" | "profile-edit";
  /** The environment's name, the org ("<host>/<org>"), or the profile's key. */
  name: string;
  /** The orgs whose git token came with this request, each with its box's hash (never a box or a token). Once approved, the gateway needs each of them. */
  orgTokens: OrgTokenHashes;
  workspaceId: string;
  status: string;
  fields: unknown;
  requestedBy: Person;
  /** The person viewing asked for it: they may reject (withdraw) it, but another admin of the org must approve it. */
  requestedByYou: boolean;
  reviewedBy: Person | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  createdAt: Date;
  filesFingerprint: string | null;
  /** The files kept with an approved request: path, checksum and size. The content comes from the files route. */
  files: ApprovedFileSummary[] | null;
}

/** `offDisk`: the repositories the files leave off the disk, for the approver to read. `emptyDisk`: EMPTY_DISK_WARNING when that is all of them. */
export type Preview = { ok: true; fingerprint: string; files: GeneratedFile[]; offDisk: OffDiskRepo[]; emptyDisk: string | null } | { ok: false; problems: string[] };

/** An approved request's files: name, size and checksum. */
const savedFiles = (row: RequestRow): ApprovedFileSummary[] | null => (row.status === "approved" && Array.isArray(row.files) ? (row.files as unknown as ApprovedFileSummary[]) : null);

/** The org whose token a waiting request replaces, or null for any other request. */
const replacedOrg = (row: RequestRow): string | null => replacement(row)?.org ?? null;

/** The orgs whose token came with a waiting request, each with its box's hash: the one it replaces, or those its environment needed. */
function broughtTokens(row: RequestRow): OrgTokenHashes {
  const replaced = replacement(row);
  return replaced ? { [replaced.org]: replaced.boxHash } : savedRequest(row.fields).orgTokens;
}

const kindOf = (row: RequestRow): RequestView["kind"] => (replacedOrg(row) ? "org-token" : isEditRequest(row) ? "profile-edit" : "environment");

/** `viewerId`: who is looking, as the queue keeps a requester (the verified Claw user id). */
async function views(store: RequestStore, rows: RequestRow[], viewerId: string): Promise<RequestView[]> {
  const ids = [...new Set(rows.flatMap((row) => [row.requestedByUserId, ...(row.reviewedByUserId ? [row.reviewedByUserId] : [])]))];
  const people = new Map((await store.people(ids)).map((person) => [person.id, person]));
  const person = (id: string): Person => ({ id, name: people.get(id)?.name ?? null, email: people.get(id)?.email ?? null });
  return rows.map((row) => ({
    id: row.id,
    kind: kindOf(row),
    name: row.key,
    orgTokens: row.orgTokens ?? broughtTokens(row),
    workspaceId: row.workspaceId,
    status: row.status,
    fields: row.fields,
    requestedBy: person(row.requestedByUserId),
    requestedByYou: row.requestedByUserId === viewerId,
    reviewedBy: row.reviewedByUserId ? person(row.reviewedByUserId) : null,
    reviewedAt: row.reviewedAt,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt,
    filesFingerprint: row.filesFingerprint,
    files: savedFiles(row),
  }));
}

/**
 * Names that already stand for something in the deploy folder: an environment set up by hand, its warm pool, or
 * another folder. claw-auth cannot see that folder, and lotus and lamf are left out of the built-in list when
 * their git host is not set, so they are named here. The operator adds the private ones in reservedNames.
 */
const NAMES_IN_USE = new Set(["lotus", "lamf", "agent-workspace", "video-studio", "workflows-sandbox", "generated-environments", "sandbox-router-ws", "kata-workspace"]);

/**
 * Why a name cannot be used for a new environment, or null. A name is taken
 * once, for good, across every workspace and every org (their environments are
 * in one cluster; whose name it is, is never said): every object of an environment is
 * named from it, and a row under a built-in's name would stand in for that
 * built-in everywhere. So a name is refused when it is
 *  - a built-in's, or kept for the shared read-only sandbox;
 *  - on the platform's list of environments that already have a deploy folder;
 *  - an existing profile's, in any workspace of any org;
 *  - one whose template (derived from it) is a template that holds no code, or
 *    is the template of any existing profile, or a copy of one: the new files
 *    would replace that environment's objects, and its record would become
 *    this one's;
 *  - held by a request that is waiting, any org's.
 * `exceptRequestId`: the request being approved holds its own name.
 */
export async function nameProblem(
  store: RequestStore,
  name: string,
  options: { exceptRequestId?: string; reservedNames?: readonly string[] } = {},
): Promise<string | null> {
  const template = environmentNames(name).template;
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, name)) return `"${name}" is the name of a built-in environment`;
  if (isSharedSandboxProfileKey(name)) return `"${name}" is kept for the shared read-only sandbox`;
  if (NAMES_IN_USE.has(name) || options.reservedNames?.includes(name)) return `"${name}" is the name of an environment that already has a folder in the deploy repo`;
  if (isNoCodeTemplate(template)) return `"${name}" would give its template the name of one that holds no code ("${template}")`;
  const profiles = await store.profilesOfEveryOrg();
  if (profiles.some((profile) => profile.key === name)) return `the name "${name}" is already taken`;
  // a template with rotation copies: the runtime would hand out the existing copies' disks under the new name
  const known = [...Object.values(DEFAULT_REPO_CONFIGS).map((config) => config.template), ...rotatedTemplateNames(), ...profiles.flatMap((profile) => (profile.template ? [profile.template] : []))];
  if (known.some((existing) => isTemplateOrCopy(existing, template) || isTemplateOrCopy(template, existing))) {
    return `"${name}" would name its template "${template}", which is the template of an existing environment or a copy of it`;
  }
  const waiting = await store.waitingInAnyOrg(name);
  if (waiting === null || waiting === options.exceptRequestId) return null;
  return (await store.find(waiting)) ? `a request for "${name}" is already waiting for review` : `the name "${name}" is already taken`;
}

/** The platform's cluster values as this Claw org has them; null while they are missing. */
const ownCluster = (platform: SandboxEnvironmentPlatform, clawOrg: string): OrgCluster | null => platform.cluster && clusterFor(platform.cluster, clawOrg);

function settingsOrRefuse(input: unknown, platform: SandboxEnvironmentPlatform, clawOrg: string): EnvironmentSettings {
  if (!platform.lists) throw badRequest(`Sandbox environment requests are not set up on this deployment:\n${platform.listProblems.join("\n")}`);
  const parsed = parseEnvironmentSettings(input, platform.lists, ownCluster(platform, clawOrg));
  if (!parsed.ok) throw badRequest(parsed.problems.join("\n"));
  return parsed.settings;
}

/**
 * What GitHub says of a request's repositories, asked only when it pre-builds a disk: with none, nothing is put on a disk
 * and GitHub is not asked.
 */
async function diskVisibility(store: Pick<RequestStore, "repoVisibility">, settings: unknown): Promise<RepoVisibility> {
  return prebuildsDisk(settings as { prebuildDisk?: unknown }) ? store.repoVisibility(listedRepos(settings)) : new Map();
}

/** The repositories of a request that pre-builds a disk that GitHub said nothing of: its files wait for them. None with no disk. */
const unansweredOf = (settings: EnvironmentSettings, visibility: RepoVisibility) =>
  prebuildsDisk(settings) ? diskPlan(resolveRepos(settings), visibility).offDisk.filter((repo) => repo.reason === "unknown") : [];

/** The places on the signed list of a request's repositories; none when they don't read (the settings check says why). */
function listedRepos(settings: unknown): string[] {
  try {
    return resolveRepos(settings as EnvironmentSettings).map((repo) => repo.scopeRepo);
  } catch {
    return [];
  }
}

/**
 * What off-disk problems refuse, in words: each problem (400), or, when all that refuses them is GitHub saying nothing
 * of a repository, one line that says to try again (503, as an approval answers then). Null when there is none.
 */
function offDiskRefusal(found: readonly OffDiskProblem[]): HttpError | null {
  if (found.length === 0) return null;
  if (found.every((problem) => problem.waitsFor.length > 0)) {
    const repos = [...new Set(found.flatMap((problem) => problem.waitsFor))];
    return new HttpError(503, `GitHub did not say whether ${repos.join(", ")} is public, so this can't be checked yet; try again in a few minutes`);
  }
  return badRequest(found.map((problem) => problem.problem).join("\n"));
}

/**
 * Refuses settings that would install packages for, or run the extra build commands in, a repository the builder leaves
 * off the disk (settings.ts offDiskFindings). GitHub is asked only when the settings have either.
 */
async function offDiskOrRefuse(store: RequestStore, settings: EnvironmentSettings): Promise<void> {
  if (!prebuildsDisk(settings)) return;
  const installs = settings.steps.some((step) => step.type === "install" && step.packages.length > 0);
  if (!installs && !settings.extraBuildCommands?.trim()) return;
  const refusal = offDiskRefusal(offDiskFindings(settings, await store.repoVisibility(listedRepos(settings))));
  if (refusal) throw refusal;
}

/**
 * Why a change of a profile can't be, for its new install steps: one installs packages in a repository off the
 * environment's disk (profile-edits.ts editOffDiskProblems). GitHub is asked only for a change that brings an install
 * step with packages.
 */
async function editOffDisk(store: RequestStore, profile: EditableProfile | null, config: Record<string, unknown> | undefined): Promise<OffDiskProblem[]> {
  if (!profile || !config) return [];
  const asks = editVisibilityAsks(profile, config);
  if (asks === null) return [];
  return editOffDiskProblems(profile, config, asks.length > 0 ? await store.repoVisibility(asks) : new Map());
}

/**
 * The git orgs this Claw org has a token for: those set up by hand for it (the platform's list) and the vault's. Throws
 * when they can't be read: an org without a token is never taken for one that has it, nor the other way round.
 */
async function orgsWithToken(store: RequestStore, cluster: Cluster): Promise<ReadonlySet<string>> {
  return new Set([...orgsSetUpByHand(cluster, store.clawOrg), ...(await store.orgTokens()).map((token) => token.org)]);
}

/** A request is for a workspace of its own org: another org's, or one nobody knows, is refused alike. */
async function ownWorkspaceOrRefuse(store: RequestStore, workspaceId: string): Promise<void> {
  if (!(await store.ownsWorkspace(workspaceId))) throw badRequest("workspaceId: not a workspace of your organization");
}

/**
 * The approval screen's line, in red with the other reasons it can't be approved (requestDetail), for a request whose
 * workspace is not one of the org's now: the approval refuses it (ownWorkspaceOrRefuse).
 */
const NOT_OUR_WORKSPACE_SHOWN = "This request's workspace is not one of your organization's now, so it can't be approved. You can still reject it.";

/** What memberOrRefuse says to the person who asks, to the admin who approves, and to the admin who switches a profile. */
const NOT_A_MEMBER = {
  request: "workspaceId: you are not a member of this workspace, so you can't ask for an environment for it",
  edit: "you are not a member of this profile's workspace, so you can't ask for a change of it",
  approval: "The person who asked for this is not a member of its workspace now, so it can't be approved. Nothing was changed. You can still reject it.",
  /** The approval screen's line, in red with the other reasons it can't be approved (requestDetail). */
  shown: "The person who asked for this is not a member of its workspace now. You can still reject it.",
  switch: "You are not a member of this profile's workspace, so you can't switch it on or off. Nothing was changed.",
};

/**
 * The person who asks is a member of the workspace the environment or profile is for (their role there is not checked
 * here): when they ask, and again when it is approved.
 */
async function memberOrRefuse(store: Pick<RequestStore, "isWorkspaceMember">, workspaceId: string, userId: string, refusal: string): Promise<void> {
  if (!(await store.isWorkspaceMember(workspaceId, userId))) throw badRequest(refusal);
}

/**
 * A workspace's profile is switched on or off only by a member of that workspace, as a change of it is asked for only
 * by one (admin-sandbox-repos.ts, sandbox-profiles-internal.ts). A built-in belongs to no workspace: an admin of the
 * org switches it for the org, as before. `userId`: the Claw user who switches it.
 */
export async function switchedByMemberOrRefuse(
  profile: { key: string; workspaceId: string | null },
  userId: string,
  store: Pick<RequestStore, "isWorkspaceMember"> = sandboxRepoConfigRequestRepository,
): Promise<void> {
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, profile.key)) return;
  // any other profile with no workspace has no member, so nobody switches it
  if (!profile.workspaceId) throw badRequest(NOT_A_MEMBER.switch);
  await memberOrRefuse(store, profile.workspaceId, userId, NOT_A_MEMBER.switch);
}

/**
 * The files a request would give, generated from the saved row. Nothing is saved. `visibility`: what GitHub says of its
 * repositories now (RequestStore.repoVisibility).
 */
export function previewOf(platform: SandboxEnvironmentPlatform, row: RequestRow, visibility: RepoVisibility): Preview {
  if (!platform.lists) return { ok: false, problems: platform.listProblems };
  const parsed = parseEnvironmentSettings(savedRequest(row.fields).settings, platform.lists, ownCluster(platform, row.orgId));
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  if (!platform.cluster) {
    return { ok: false, problems: ["The deploy files cannot be generated until the platform's cluster values are filled in:", ...platform.clusterProblems] };
  }
  try {
    const set = generate(platform, row, parsed.settings, visibility);
    // files are made only once GitHub has said of every github.com repository, so each one off the disk stays off it
    const emptyDisk = prebuildsDisk(parsed.settings) && set.offDisk.length === resolveRepos(parsed.settings).length ? EMPTY_DISK_WARNING : null;
    return { ok: true, fingerprint: set.fingerprint, files: set.files, offDisk: set.offDisk, emptyDisk };
  } catch (err) {
    if (err instanceof GenerationRefused) return { ok: false, problems: err.problems };
    if (err instanceof GitScopeError) return { ok: false, problems: [err.message] };
    throw err;
  }
}

type Cluster = NonNullable<SandboxEnvironmentPlatform["cluster"]>;

function generate(platform: SandboxEnvironmentPlatform, row: RequestRow, settings: EnvironmentSettings, visibility: RepoVisibility): GeneratedSet {
  const { lists } = platform;
  const cluster = ownCluster(platform, row.orgId);
  if (!lists || !cluster) throw new GenerationRefused(["the platform's values are not filled in"]);
  const set = generateEnvironmentFiles({ settings, lists, cluster, visibility, requestId: row.id });
  // every set, for a preview or an approval: one that fails a rule is not shown as approvable and is never saved
  const failed = checklistProblems({ files: set.files, fingerprint: set.fingerprint, settings, lists, cluster, visibility });
  if (failed.length > 0) throw new GenerationRefused(["The generated files do not pass the security checklist, so they are not offered:", ...failed]);
  return set;
}

/**
 * What comes with a request from the browser of the person who asks: who they are, the id it is all signed for, what
 * they ask signed by their device, and the git org tokens they typed, in their boxes.
 */
export interface SentRequest {
  actor: SandboxActor;
  requestId: string;
  ask: SentAsk;
  tokens: SentOrgToken[];
}

/**
 * Refuses a request whose saved form would not be what the person signed: the data plane would refuse its approval.
 * `saved`: the hash of what would be saved.
 */
async function signedOrRefuse(ask: SentAsk, saved: () => Promise<string>): Promise<void> {
  let hash: string;
  try {
    hash = await saved();
  } catch (err) {
    if (err instanceof GitScopeError || err instanceof ApprovalShapeError) throw badRequest(err.message);
    throw err;
  }
  if (hash !== ask.hash) throw badRequest("What your browser signed is not what would be saved, so nothing was sent; reload the page and send it again", "ask-changed");
}

/**
 * Refuses a request whose tokens are not exactly the ones it needs: one for each git org this Claw org has none for. Before the
 * platform's cluster values are filled in nobody can say which orgs have one: then none is taken, and the approval
 * (which needs those values too) checks it. The org's list of git tokens is read only when the request has a git org.
 */
async function checkSentTokens(store: RequestStore, platform: SandboxEnvironmentPlatform, orgs: readonly string[], sent: readonly string[]): Promise<void> {
  if (!platform.cluster) {
    if (sent.length > 0) throw badRequest("Git org tokens cannot be taken until the platform's cluster values are filled in");
    return;
  }
  const needed = orgs.length > 0 ? neededOrgTokens(orgs, await orgsWithToken(store, platform.cluster)) : [];
  const problems = [
    ...needed.filter((org) => !sent.includes(org)).map((org) => `${org}: your organization has no git token for this org yet, so this request must bring one`),
    ...sent.filter((org) => !needed.includes(org)).map((org) => `${org}: no token is needed for this org`),
    ...(new Set(sent).size < sent.length ? ["orgTokens: an org is listed twice"] : []),
  ];
  if (problems.length > 0) throw badRequest(problems.join("\n"));
}

/**
 * Saves the request (`save`) first, then hands what came with it to the data plane in one call: what is asked for, as
 * signed, with every token in its box (sandbox-env/ask), which the data plane keeps all of or none of. A request that
 * only replaces an org's token (`environment` null) has no ask: its one box goes alone (sandbox-env/org-token), which
 * is all or nothing too. An id in use is refused before anything is written, so one request's never stands in
 * another's place, and a row that can't be saved sends nothing.
 *
 * When the data plane does not take it, the row is deleted again (claw-auth's own: no passkey) and its error answered,
 * so nothing is left for this id on either side. Should that delete fail too, it is logged, and the row stays with
 * nothing kept for it at the data plane: it can't be approved (the data plane has no ask or box for it), and an
 * admin's reject removes it (the data plane answers a reject of nothing kept). One case this can't see: the data
 * plane kept it but its answer was lost; then the row is deleted and the data plane keeps the ask and boxes of an id
 * with no row, which nothing here can reject.
 */
async function saveThenKeep(
  store: RequestStore,
  plane: ApprovalPlane,
  sent: { actor: SandboxActor; requestId: string } & ({ environment: string; ask: SentAsk; tokens: SentOrgToken[] } | { environment: null; token: SentOrgToken }),
  save: () => Promise<RequestRow>,
): Promise<RequestRow> {
  const { actor, requestId } = sent;
  if (await store.find(requestId)) throw conflict("This request was already sent; start a new one");
  const row = await save();
  try {
    if (sent.environment === null) {
      const { org, box, deviceSignature } = sent.token;
      await onDataPlane(`git token of ${org}`, () => plane.keepToken({ actor, environment: null, requestId, org, box, deviceSignature }));
    } else {
      const { environment, ask, tokens } = sent;
      await onDataPlane("request", () => plane.keepAsk({ actor, environment, requestId, ...ask, tokens }));
    }
  } catch (err) {
    try {
      await store.discard(requestId);
    } catch (discardErr) {
      log.error(
        `[request] request ${requestId}: the data plane did not keep it, and its row could not be deleted: it waits with nothing kept for it at the data plane, so it can't be approved; an admin's reject removes it. ${errMsg(discardErr)}`,
      );
    }
    throw err;
  }
  return row;
}

export async function submitRequest(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  userId: string,
  input: unknown,
  sent: SentRequest,
  plane: ApprovalPlane = defaultApprovalPlane,
): Promise<RequestView> {
  const settings = settingsOrRefuse(input, platform, store.clawOrg);
  await ownWorkspaceOrRefuse(store, settings.workspaceId);
  await memberOrRefuse(store, settings.workspaceId, userId, NOT_A_MEMBER.request);
  // GitHub only for a request of a member of one of the org's workspaces: its calls with no login are few an hour
  await offDiskOrRefuse(store, settings);
  const taken = await nameProblem(store, settings.name, platform.cluster ? { reservedNames: platform.cluster.reservedNames } : {});
  if (taken) throw conflict(taken);
  const { requestId, ask, tokens } = sent;
  await checkSentTokens(store, platform, orgsOf(settings), tokens.map((token) => token.org));
  const fields = { ...settings, ...(tokens.length > 0 ? { orgTokens: sentHashes(tokens) } : {}) };
  await signedOrRefuse(ask, () => environmentAskHash({ requestId, fields }));
  const saved = await saveThenKeep(store, plane, { ...sent, environment: settings.name }, () =>
    store.create({ id: requestId, key: settings.name, workspaceId: settings.workspaceId, fields: fields as unknown as Prisma.InputJsonValue, requestedByUserId: userId }),
  );
  return (await views(store, [saved], userId))[0]!;
}

/**
 * A request to replace this Claw org's token for one git org: the new one waits at the data plane until another admin
 * approves. Only for a git org whose token the vault holds; one set up on the gateway by hand is replaced there.
 */
export async function submitReplacement(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  userId: string,
  sent: { actor: SandboxActor; requestId: string } & SentOrgToken,
  plane: ApprovalPlane = defaultApprovalPlane,
): Promise<RequestView> {
  const { actor, requestId, org, box, deviceSignature } = sent;
  if (orgsSetUpByHand(platform.cluster, store.clawOrg).includes(org)) throw badRequest(`${org}: this org's token was set up on the git gateway by hand; an operator replaces it there`);
  if (!(await store.orgTokens()).some((token) => token.org === org)) throw notFound(`${org} has no git token to replace`);
  if (await store.activeForKey(org)) throw conflict(`a new token for ${org} is already waiting for review`);
  const row = await saveThenKeep(store, plane, { actor, requestId, environment: null, token: { org, box, deviceSignature } }, () =>
    store.create({ id: requestId, key: org, workspaceId: NO_WORKSPACE, fields: replacementFields(org, orgTokenBoxHash(box)), requestedByUserId: userId }),
  );
  return (await views(store, [row], userId))[0]!;
}

/** A profile as the form that changes it starts from. */
export interface EditableView {
  key: string;
  /** Names the config this was read from: a change sent with it is refused once the profile changed. */
  baseHash: string;
  /** The config exactly as the vault keeps it: the browser checks that `baseHash` is its hash, makes the change on it and signs the whole. */
  stored: Readonly<Record<string, unknown>>;
  /** The profile as a run reads it. */
  config: unknown;
  /**
   * Each of its repositories with the access and branches its sandboxes get now: what its approval gave, with the
   * approved changes since (xyne-claw-shared profile-changes.ts environmentRepoList). null when they don't read.
   */
  repos: EnvironmentRepoAccess[] | null;
  /** A change of it is waiting for review: there is one at a time. */
  waitingRequestId: string | null;
}

export async function profileToEdit(store: RequestStore, key: string): Promise<EditableView> {
  const found = editableProfile(await store.vaultProfiles(), key);
  if (!found.ok) throw conflict(found.problem);
  const { stored, config, approved } = found.profile;
  const active = await store.activeForKey(key);
  return { key, baseHash: configHash(stored), stored, config, repos: repoListOf(stored, approved), waitingRequestId: active?.status === "pending" ? active.id : null };
}

/**
 * A request to change a profile: what the form sent, put on the config the vault has now. Nothing is changed until
 * another admin of the org approves it.
 */
export async function submitEdit(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  userId: string,
  key: string,
  asked: { baseHash: string; changes: ProfileChanges },
  sent: SentRequest,
  plane: ApprovalPlane = defaultApprovalPlane,
): Promise<RequestView> {
  const profiles = await store.vaultProfiles();
  const found = editableProfile(profiles, key);
  if (!found.ok) throw conflict(found.problem);
  const { stored, workspaceId } = found.profile;
  // the profile's workspace is one of the org's, as for a new environment, before who is in it is asked
  await ownWorkspaceOrRefuse(store, workspaceId);
  await memberOrRefuse(store, workspaceId, userId, NOT_A_MEMBER.edit);
  const { baseHash, changes } = asked;
  if (configHash(stored) !== baseHash) throw conflict("This profile was changed after you opened it; open it again and make your change from there", "profile-changed");
  if ((await store.activeForKey(key))?.status === "pending") throw conflict(`a change of "${key}" is already waiting for review; it must be approved or rejected first`);
  let config: Record<string, unknown>;
  try {
    config = editedConfig(stored, changes);
  } catch (err) {
    // an added repository's address, or the stored profile's access of its repositories, that doesn't read
    if (err instanceof GitScopeError) throw badRequest(`${changes.addRepos?.length ? "addRepos" : "repoAccess"}: ${err.message}`);
    throw err;
  }
  const { requestId, ask, tokens } = sent;
  const orgTokens = sentHashes(tokens);
  const edit = { baseHash, config };
  const fields = { ...editFields(edit), ...(tokens.length > 0 ? { orgTokens } : {}) };
  const state = editState(profiles, { key, fields, requestedByUserId: userId }, orgTokens, platform);
  if (state.done) throw badRequest("this changes nothing");
  if (state.problems.length > 0) throw badRequest(state.problems.join("\n"));
  // after the member check: GitHub's calls with no login are few an hour
  const offDisk = offDiskRefusal(await editOffDisk(store, found.profile, config));
  if (offDisk) throw offDisk;
  if (state.orgs.length > 0 || tokens.length > 0) await checkSentTokens(store, platform, state.orgs, tokens.map((token) => token.org));
  await signedOrRefuse(ask, () => profileEditAskHash({ key, ...edit, orgTokens }));
  const saved = await saveThenKeep(store, plane, { ...sent, environment: key }, () =>
    store.create({ id: requestId, key, workspaceId, fields: fields as unknown as Prisma.InputJsonValue, requestedByUserId: userId }),
  );
  return (await views(store, [saved], userId))[0]!;
}

/** The git orgs this Claw org has a token for: in the vault, and set up on the gateway by hand. Never a token. */
export interface OrgTokenList {
  /** The Claw org they belong to: part of the gateway's file name and of what the browser encrypts a new token for. */
  clawOrg: string;
  orgs: Array<{ org: string; version: number; requestedBy: Person; approvedBy: Person; approvedAt: Date; /** A new token for it is waiting for review. */ replacementWaiting: boolean }>;
  setUpByHand: string[];
}

/** The org's git tokens, read with the admin's passkey for exactly that, which this request carries. */
export async function orgTokenList(store: RequestStore, platform: SandboxEnvironmentPlatform): Promise<OrgTokenList> {
  const tokens = await store.orgTokens();
  const people = new Map((await store.people([...new Set(tokens.flatMap((token) => [token.requestedBy, token.approvedBy]))])).map((person) => [person.id, person]));
  const person = (id: string): Person => ({ id, name: people.get(id)?.name ?? null, email: people.get(id)?.email ?? null });
  const waiting = new Set((await store.list("pending")).flatMap((row) => replacedOrg(row) ?? []));
  return {
    clawOrg: store.clawOrg,
    orgs: tokens
      .map(({ org, version, requestedBy, approvedBy, approvedAt }) => ({ org, version, requestedBy: person(requestedBy), approvedBy: person(approvedBy), approvedAt, replacementWaiting: waiting.has(org) }))
      .sort((a, b) => a.org.localeCompare(b.org)),
    setUpByHand: [...orgsSetUpByHand(platform.cluster, store.clawOrg)].sort(),
  };
}

export interface OrgChoices {
  /** The id of a new request: what its person signs names it. Unused, and only this answer's. */
  requestId: string;
  /** The Claw org the tokens are for: the browser encrypts each one for it, and the gateway opens it for no other. */
  clawOrg: string;
  orgs: Array<OrgTokenState>;
  /** The addresses this can't take, by their git host, and why: the form says it before the request is sent. */
  refused: Array<{ url: string; problem: string }>;
  /** The addresses a new environment's builder would leave off the disk, and what that means: to read, never a refusal. */
  offDisk: Array<{ url: string; warning: string }>;
  /** Said when no repository would be on a new environment's disk (EMPTY_DISK_WARNING): to read, never a refusal. */
  emptyDisk: string | null;
}

/** What the form says under a repository the builder leaves off the disk. */
export const offDiskWarning = (repo: { reason: OffDiskReason; host: string }): string =>
  `not put on the disk (${offDiskWhy(repo)}). Each sandbox clones it when it starts, through the git gateway; no packages are installed for it in advance. ${MIXED_LIST_NOTE}`;

/**
 * What the form and the approval screen say when GitHub says no repository of a new environment is public, or none is
 * on GitHub: the builder puts nothing on the disk, and the disk is still made. Only to read: the request may be sent,
 * and its files are made as for any other list (generate.ts).
 */
export const EMPTY_DISK_WARNING =
  "No repository on this list is public on GitHub, so the builder puts no code on the disk. The environment still gets a disk of the size chosen, its snapshot, and a disk of that size for each sandbox, none with a repository on it; each sandbox clones every repository when it starts, through the git gateway.";

/**
 * Which git orgs these repositories belong to, and whether this Claw org has a token for each: what the form asks a token
 * for ("missing"), also when another Claw org has one. An address that isn't one is left out; sending the request says what is wrong with it.
 * An address on a git host the gateway doesn't serve is refused. `forEdit`: the repositories are added to a profile,
 * where none is ever on the disk, so nothing is said about the disk and GitHub is not asked. What is said of the disk is
 * for a request that pre-builds one: the form shows it only while that is chosen, and the choice may change after a check.
 */
export async function orgChoices(store: RequestStore, platform: SandboxEnvironmentPlatform, repos: readonly string[], forEdit = false): Promise<OrgChoices> {
  const refused: OrgChoices["refused"] = [];
  const readable = repos.flatMap((url) => {
    try {
      return resolveRepos({ repos: [{ url, branch: "main" }] }).flatMap((repo) => {
        const problem = platform.cluster && gatewayHostProblem(repo.host, platform.cluster.gatewayGitHosts);
        if (!problem) return [{ ...repo, url }];
        // its request is refused, so no token is asked for it
        refused.push({ url, problem });
        return [];
      });
    } catch (err) {
      if (err instanceof GitScopeError) return [];
      throw err;
    }
  });
  const orgs = orgsOf({ repos: readable.map(({ url }) => ({ url, branch: "main" })) });
  const withToken = platform.cluster && orgs.length > 0 ? await orgsWithToken(store, platform.cluster) : null;
  const visibility = forEdit || readable.length === 0 ? new Map() : await store.repoVisibility(readable.map((repo) => repo.scopeRepo));
  const plan = diskPlan(readable, visibility);
  const offDisk = forEdit ? [] : plan.offDisk.map((repo) => ({ url: repo.url, warning: offDiskWarning(repo) }));
  // while GitHub has not said of a repository, it may yet go on the disk
  const emptyDisk = !forEdit && readable.length > 0 && plan.onDisk.length === 0 && plan.offDisk.every((repo) => repo.reason !== "unknown") ? EMPTY_DISK_WARNING : null;
  return { requestId: randomUUID(), clawOrg: store.clawOrg, orgs: orgStates(orgs, [], withToken), refused, offDisk, emptyDisk };
}

export async function listRequests(store: RequestStore, viewerId: string, status?: string): Promise<RequestView[]> {
  return views(store, await store.list(status), viewerId);
}

export interface RequestDetail extends RequestView {
  /** The files a waiting environment's request would give; null for any other request. */
  preview: Preview | null;
  /**
   * The git orgs of a waiting environment's repositories, or of the ones a change adds, and whether this Claw org has a
   * token for each: "unknown" for each while `orgTokensUnread`.
   */
  orgs: OrgTokenState[] | null;
  /**
   * The org's list of git tokens was not read, as the request for this came without the admin's passkey for it: which
   * of `orgs` have a token is not known, nor whether a problem with one stops the approval. Ask again with the passkey.
   */
  orgTokensUnread: boolean;
  /**
   * What the approval screen points out about a waiting request (approval-warnings.ts): to read, never to refuse. What
   * refuses it is in `preview` or `edit`'s problems: a person who asked and is not a member of the workspace now is
   * refused at approval, and listed there.
   */
  warnings: ApprovalWarnings | null;
  /** A waiting change of a profile: exactly what an approval would send, what the profile is now, and why it can't be approved. */
  edit: (Pick<EditState, "before" | "workspaceId" | "problems"> & { proposal: SandboxProfileEdit | null }) | null;
  /** The vault already has what this waiting request asked for: its approval was cut short. Approving only takes it off the queue. */
  alreadyApproved: boolean;
}

/**
 * A waiting change against the profile as it is now, and that profile as it can be changed now (`profile`; null when it
 * can't be), for the disk's check (editOffDisk). The org's list of git tokens is not read.
 */
async function editStateOfRow(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow): Promise<{ state: EditState; profile: EditableProfile | null }> {
  const profiles = await store.vaultProfiles();
  const found = editableProfile(profiles, row.key);
  return { state: editState(profiles, row, savedRequest(row.fields).orgTokens, platform), profile: found.ok ? found.profile : null };
}

/**
 * A waiting change's git orgs and every reason it can't be approved but the disk's (editOffDisk). The org's list of git
 * tokens is read when the change adds a repository of a git org, unless `unread`: then each org is "unknown", and no
 * problem of a token is known.
 */
async function editOfRow(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow, state: EditState, unread = false): Promise<{ orgs: OrgTokenState[]; problems: string[] }> {
  const { orgTokens } = savedRequest(row.fields);
  const read = platform.cluster && state.orgs.length > 0;
  const withToken = unread && read ? null : read ? await orgsWithToken(store, platform.cluster!) : new Set<string>();
  const brought = Object.keys(orgTokens);
  const orgs = orgStates(state.orgs, brought, withToken);
  const unneeded = brought.filter((org) => !state.orgs.includes(org)).map((org) => `${org}: a token came for this org, but no added repository is in it`);
  return { orgs, problems: [...state.problems, ...(state.edit && state.before ? [...orgTokenProblems(orgs), ...unneeded] : [])] };
}

/**
 * The orgs of a waiting request and their tokens, for the approver. The org's list of git tokens is read when there is
 * an org, unless `unread`: then each is "unknown".
 */
async function orgsOfRow(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow, unread: boolean): Promise<OrgTokenState[]> {
  const { settings, orgTokens } = savedRequest(row.fields);
  let orgs: string[];
  try {
    orgs = orgsOf(settings as EnvironmentSettings);
  } catch {
    // settings that no longer read: the preview says what is wrong with them
    return [];
  }
  const withToken = platform.cluster && orgs.length > 0 && !unread ? await orgsWithToken(store, platform.cluster) : null;
  return orgStates(orgs, Object.keys(orgTokens), withToken);
}

/** Whether the detail of `orgs` would read the org's list of git tokens, and the request carries no passkey for that. */
const unreadFor = (store: RequestStore, platform: SandboxEnvironmentPlatform, orgs: readonly string[]): boolean => !store.readsOrgTokens && platform.cluster !== null && orgs.length > 0;

const alreadyWithToken = (orgs: readonly OrgTokenState[]): string[] => orgs.flatMap(({ org, state }) => (state === "has-token" || state === "taken" ? [org] : []));

/**
 * One request. A pending one also carries the files it would give, and its git orgs, to look at. Which of those orgs
 * have a token is read only when the request for this carries the admin's passkey for the org's list of git tokens:
 * without one, each is "unknown" and `orgTokensUnread` says so.
 */
export async function requestDetail(store: RequestStore, platform: SandboxEnvironmentPlatform, id: string, viewerId: string): Promise<RequestDetail> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  const [view] = await views(store, [row], viewerId);
  const nothing = { preview: null, orgs: null, orgTokensUnread: false, edit: null, alreadyApproved: false };
  if (row.status !== "pending") return { ...view!, ...nothing, warnings: null };
  const { id: rowId, workspaceId, requestedByUserId } = row;
  if (replacedOrg(row)) return { ...view!, ...nothing, warnings: await approvalWarnings(store, { id: rowId, workspaceId: null, requestedByUserId, settings: null }) };
  if (isEditRequest(row)) {
    const { state, profile } = await editStateOfRow(store, platform, row);
    const orgTokensUnread = unreadFor(store, platform, state.orgs);
    const { orgs, problems } = await editOfRow(store, platform, row, state, orgTokensUnread);
    const warnings = await approvalWarnings(store, { id: rowId, workspaceId: state.workspaceId, requestedByUserId, settings: null, change: { orgs: state.newOrgs }, withToken: alreadyWithToken(orgs) });
    // the approval refuses it (editFor), unless the vault has the change already
    const open = state.done === null ? state.workspaceId : null;
    const notOurs = open !== null && !(await store.ownsWorkspace(open));
    const left = open !== null && !(await store.isWorkspaceMember(open, requestedByUserId));
    // so does a new install step for a repository off the disk; GitHub is asked only once nothing else refuses it
    const disk = problems.length === 0 && !notOurs && !left && state.done === null ? offDiskRefusal(await editOffDisk(store, profile, state.edit?.config)) : null;
    const edit = {
      proposal: state.edit,
      before: state.before,
      workspaceId: state.workspaceId,
      problems: [...problems, ...(notOurs ? [NOT_OUR_WORKSPACE_SHOWN] : []), ...(disk ? [disk.message] : []), ...(left ? [NOT_A_MEMBER.shown] : [])],
    };
    return { ...view!, ...nothing, orgs, orgTokensUnread, warnings, edit, alreadyApproved: state.done !== null };
  }
  // the request is still shown when the data plane can't be read; it can't be approved then either
  const alreadyApproved = (await store.approvedOf(rowId).catch(() => null)) !== null;
  let orgsOfRequest: string[] = [];
  try {
    orgsOfRequest = orgsOf(savedRequest(row.fields).settings as EnvironmentSettings);
  } catch {
    // settings that no longer read: the preview says what is wrong with them
  }
  const orgTokensUnread = unreadFor(store, platform, orgsOfRequest);
  const orgs = await orgsOfRow(store, platform, row, orgTokensUnread);
  const problems = orgTokenProblems(orgs);
  // a token missing, or one another request added first: the approval refuses it, so it is not shown as approvable
  const generated: Preview = problems.length > 0 ? { ok: false, problems } : previewOf(platform, row, await diskVisibility(store, savedRequest(row.fields).settings));
  // so is one whose workspace is not one of the org's now, or whose person left it (approvalFor), unless the vault has it already
  const notOurs = !alreadyApproved && !(await store.ownsWorkspace(workspaceId));
  const left = !alreadyApproved && !(await store.isWorkspaceMember(workspaceId, requestedByUserId));
  const shown = [...(notOurs ? [NOT_OUR_WORKSPACE_SHOWN] : []), ...(left ? [NOT_A_MEMBER.shown] : [])];
  const preview: Preview = shown.length > 0 ? { ok: false, problems: [...(generated.ok ? [] : generated.problems), ...shown] } : generated;
  // settings that no longer pass can't be approved: the preview says why, and there is nothing to point out in them
  const parsed = platform.lists ? parseEnvironmentSettings(savedRequest(row.fields).settings, platform.lists, ownCluster(platform, row.orgId)) : null;
  return { ...view!, preview, orgs, orgTokensUnread, edit: null, alreadyApproved, warnings: await approvalWarnings(store, { id: rowId, workspaceId, requestedByUserId, settings: parsed?.ok ? parsed.settings : null, withToken: alreadyWithToken(orgs) }) };
}

/**
 * Rejects a request BY ID: in one transaction its row is deleted, the audit entry (who, the workspace, the reason) is
 * written, and the data plane drops what it keeps for it. Refused once the data plane has an
 * environment for this request: it was approved. `approverOf`: the rejecting admin as the data plane names them, and
 * their passkey, which the data plane checks for sandbox-env-reject on this request's id; without it nothing changes.
 */
export async function rejectRequest(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  userId: string,
  id: string,
  note: unknown,
  approverOf: () => Promise<{ actor: SandboxActor; passkey: AdminPasskeyProof }>,
  plane: ApprovalPlane = defaultApprovalPlane,
): Promise<RequestView> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  if (note !== undefined && note !== null && typeof note !== "string") throw badRequest("note must be text");
  // the vault has it already (an approval cut short): approving takes it off the queue
  const inVault = isEditRequest(row) ? (await editStateOfRow(store, platform, row)).state.done : await store.approvedOf(id);
  if (inVault) throw conflict("This request was approved; it can no longer be rejected");
  const text = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  const audit: AuditLogEntry = {
    actorUserId: userId,
    eventType: "SANDBOX_ENVIRONMENT_REJECTED",
    targetId: `sandbox-environment-request:${row.id}`,
    description: { "org-token": `New git token for "${row.key}" rejected`, "profile-edit": `Change of sandbox profile "${row.key}" rejected`, environment: `Sandbox environment "${row.key}" rejected` }[kindOf(row)],
    metadata: { kind: "sandboxEnvironmentRequest", requestId: row.id, name: row.key, workspaceId: row.workspaceId, requestedByUserId: row.requestedByUserId, reason: text },
  };
  const drop = async (): Promise<void> => {
    const { actor, passkey } = await approverOf();
    await onDataPlane("rejection", () => plane.dropPending({ actor, passkey, environment: replacedOrg(row) ? null : row.key, requestId: row.id }));
  };
  if (!(await store.reject({ id, audit }, drop))) throw conflict("Request is no longer pending");
  const rejected: RequestRow = { ...row, status: "rejected", reviewedByUserId: userId, reviewedAt: new Date(), reviewNote: text };
  return (await views(store, [rejected], userId))[0]!;
}

/** The refusal when the admin approving a request is the one who asked for it. */
export const SELF_APPROVAL_REFUSED =
  "You asked for this, so another admin of your organization must approve it. Nothing was changed. You can still reject (withdraw) it.";

/**
 * No self-approval: whoever asked for an environment can't approve it, another admin of the org must. Checked first, so
 * nothing is generated, asked of the data plane, written or deleted. The same id the queue keeps for the requester:
 * both are the verified Claw user (require-auth.ts). Rejecting (withdrawing) one's own request stays allowed. The
 * data plane and the vault refuse it too.
 */
function refuseSelfApproval(row: RequestRow, userId: string): void {
  if (row.requestedByUserId === userId) throw new HttpError(403, SELF_APPROVAL_REFUSED, "self-approval");
}

/**
 * What approving `row` sends the data plane, made from the saved row and checked again: the settings, the name, the
 * files, the profile, the template rule, and each git org's token. A request that no longer passes is refused.
 * `readsOrgTokens`: false for the approval's first step, which reads no list of git tokens (so it needs no passkey for
 * one): the approval itself reads it and checks every org again before anything is written.
 */
async function approvalFor(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  row: RequestRow,
  readsOrgTokens = true,
): Promise<{ approval: Approval; filesFingerprint: string; files: ApprovedFileSummary[] }> {
  const { settings: saved, orgTokens } = savedRequest(row.fields);
  const settings = settingsOrRefuse(saved, platform, store.clawOrg);
  if (settings.name !== row.key || settings.workspaceId !== row.workspaceId || canonicalJson(settings) !== canonicalJson(saved)) throw badRequest("The saved request does not match its own settings");
  if (!platform.cluster) {
    throw badRequest(`The deploy files cannot be generated until the platform's cluster values are filled in:\n${platform.clusterProblems.join("\n")}`);
  }
  await ownWorkspaceOrRefuse(store, settings.workspaceId);
  await memberOrRefuse(store, settings.workspaceId, row.requestedByUserId, NOT_A_MEMBER.approval);
  const taken = await nameProblem(store, settings.name, { exceptRequestId: row.id, reservedNames: platform.cluster.reservedNames });
  if (taken) throw conflict(taken);
  // every org has a token, or this request brings its first one; the vault refuses one that came too late as well
  const orgs = orgsOf(settings);
  if (readsOrgTokens) {
    const orgProblems = orgTokenProblems(orgStates(orgs, Object.keys(orgTokens), orgs.length > 0 ? await orgsWithToken(store, platform.cluster) : new Set<string>()));
    if (orgProblems.length > 0) throw conflict(orgProblems.join("\n"));
  }

  const profile = parseRepoSetupConfig(profileFromSettings(settings));
  if (!profile.ok) throw badRequest(`The profile of this request is not valid — ${profile.error}`);
  const visibility = await diskVisibility(store, settings);
  // GitHub did not answer: nothing is wrong with the request, so it is no refusal; the files are made once it answers
  const unanswered = unansweredOf(settings, visibility);
  if (unanswered.length > 0) {
    throw new HttpError(503, `GitHub did not say whether ${unanswered.map((repo) => repo.scopeRepo).join(", ")} is public, so the files can't be made yet; try again in a few minutes`);
  }
  try {
    const set = generate(platform, row, settings, visibility);
    // The template rule, with this environment's own record added as the approval will add it: the
    // profile lists every repository, so every one its disk can hold, and nothing else is on record for its template.
    const record = { ...(await store.diskRecord()), [`${settings.name} (approved request)`]: profile.config };
    const ruleProblem = templateRuleProblem(record, profile.config, settings.name);
    if (ruleProblem) throw badRequest(ruleProblem);
    const files = set.files.map((file) => ({ path: file.path, sha256: file.sha256, bytes: Buffer.byteLength(file.content, "utf8") }));
    // made by the function the approver's browser checks it with, from the same fields and files
    const approval = environmentApproval({ requestId: row.id, fields: row.fields, files: set.files, requestedBy: row.requestedByUserId });
    // the files' fingerprint as the vault works it out (and lists it): SHA-256 of their canonical JSON
    const filesFingerprint = createHash("sha256").update(canonicalJson(approval.files), "utf8").digest("hex");
    return { approval, filesFingerprint, files };
  } catch (err) {
    if (err instanceof GenerationRefused) throw badRequest(err.problems.join("\n"));
    if (err instanceof GitScopeError || err instanceof ApprovalShapeError) throw badRequest(err.message);
    throw err;
  }
}

/**
 * What an admin's browser gets to approve a request: the whole approval, or the whole edit of a profile, which it
 * hashes into the passkey's target; or the approved request, when the vault already had it.
 */
export type PreparedApproval = { approval: Approval } | { edit: SandboxProfileEdit } | { approved: RequestView };

/**
 * An environment the data plane already has for this waiting request (an approval cut short after its call): the row
 * is taken off the queue, under the name of the admin whose passkey approved it. Null when it has none. The data plane
 * may still keep the request's ask and token boxes (it stopped after the vault took the approval, before it dropped
 * them). `again`: this approval's own passkey, which approve carries: the same approval goes with it once more, in the
 * row's transaction, and the data plane answers it from the vault's row and drops what it keeps for the request (the
 * row stays when it refuses). prepare carries no passkey: then the row only leaves the queue, and what the data plane
 * still keeps stays there, as nothing here may drop it without an admin's passkey.
 */
async function finishApproved(
  store: RequestStore,
  row: RequestRow,
  userId: string,
  again?: { platform: SandboxEnvironmentPlatform; who: { actor: SandboxActor; passkey: AdminPasskeyProof }; plane: ApprovalPlane },
): Promise<RequestView | null> {
  const done = await store.approvedOf(row.id);
  if (!done) return null;
  // made before the transaction: GitHub is asked for it
  const approval = again ? await approvalAgain(store, again.platform, row) : null;
  const confirm = async (): Promise<void> => {
    if (again && approval) await onDataPlane("approval", () => again.plane.approve({ ...again.who, requestId: row.id, ...approval }));
  };
  await store.approve({ id: row.id, audit: approvedAudit(row, done.reviewedByUserId ?? userId, done.filesFingerprint, savedFiles(done)) }, confirm);
  return (await views(store, [(await store.find(row.id)) ?? done], userId))[0]!;
}

/**
 * The approval of a request the vault has already, made again from the saved row as approvalFor made it: the data
 * plane takes it only when it is exactly the one the passkey approved, and the vault only when it is the one it has.
 * None of approvalFor's checks of a new environment, which the vault's own one fails now (its name, its orgs' first
 * tokens) and which were made when the vault took it.
 */
async function approvalAgain(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow): Promise<Approval> {
  const settings = settingsOrRefuse(savedRequest(row.fields).settings, platform, store.clawOrg);
  const visibility = await diskVisibility(store, settings);
  // without GitHub's answer the files would not be the approved ones
  const unanswered = unansweredOf(settings, visibility);
  if (unanswered.length > 0) {
    throw new HttpError(503, `GitHub did not say whether ${unanswered.map((repo) => repo.scopeRepo).join(", ")} is public, so this can't be finished yet; try again in a few minutes`);
  }
  try {
    const { files } = generate(platform, row, settings, visibility);
    return environmentApproval({ requestId: row.id, fields: row.fields, files, requestedBy: row.requestedByUserId });
  } catch (err) {
    if (err instanceof GenerationRefused) throw badRequest(err.problems.join("\n"));
    if (err instanceof GitScopeError || err instanceof ApprovalShapeError) throw badRequest(err.message);
    throw err;
  }
}

const approvedAudit = (row: RequestRow, approver: string, filesFingerprint: string | null, files: ApprovedFileSummary[] | null): AuditLogEntry => ({
  actorUserId: approver,
  eventType: "SANDBOX_ENVIRONMENT_APPROVED",
  targetId: `sandbox-environment-request:${row.id}`,
  description: `Sandbox environment "${row.key}" approved`,
  metadata: { kind: "sandboxEnvironmentRequest", requestId: row.id, name: row.key, workspaceId: row.workspaceId, requestedByUserId: row.requestedByUserId, filesFingerprint, files },
});

/** `before`: the profile until now; null when the vault had the change already, and what was there before is gone. */
const editedAudit = (row: RequestRow, edit: SandboxProfileEdit, approver: string, before: Record<string, unknown> | null): AuditLogEntry => ({
  actorUserId: approver,
  eventType: "SANDBOX_PROFILE_EDITED",
  targetId: `sandbox-environment-request:${row.id}`,
  description: `Change of sandbox profile "${row.key}" approved`,
  metadata: {
    kind: "sandboxProfileEdit",
    requestId: row.id,
    name: row.key,
    requestedByUserId: row.requestedByUserId,
    orgTokens: edit.orgTokens ?? {},
    ...(before
      ? { changes: profileChanges(before, edit.config).map((change) => ({ field: change.field, before: change.before ?? null, after: change.after ?? null })) }
      : { config: splitApprovedConfig(edit.config).config }),
  },
});

const editApproved = async (store: RequestStore, row: RequestRow, approver: string, viewerId: string): Promise<RequestView> =>
  (await views(store, [{ ...row, status: "approved", reviewedByUserId: approver, reviewedAt: new Date() }], viewerId))[0]!;

/**
 * A change the vault already has: the request is taken off the queue, as an environment's (finishApproved). The data
 * plane may still keep its ask and token boxes (it stopped after the vault took the change, before it dropped them).
 * `confirm`: approve's, with this edit's own passkey: the same edit sent again, which the data plane, finding it in the
 * vault's row, answers by dropping what it keeps for the request. prepare has no passkey: the row only leaves the queue.
 */
async function finishEdit(store: RequestStore, row: RequestRow, edit: SandboxProfileEdit, approver: string, viewerId: string, confirm: () => Promise<void> = async () => undefined): Promise<RequestView> {
  if (!(await store.approve({ id: row.id, audit: editedAudit(row, edit, approver, null) }, confirm))) throw conflict("Request is no longer pending");
  return editApproved(store, row, approver, viewerId);
}

/**
 * The change an approval would make, checked again against the profile as it is now: its workspace one of the org's, as
 * for a new environment, and the person who asked still a member of it; or that the vault already has it.
 * `readsOrgTokens`: false for the approval's first step, which reads no list of git tokens; the approval does.
 */
async function editFor(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow, readsOrgTokens = true): Promise<{ edit: SandboxProfileEdit; before: Record<string, unknown> | null; done: EditState["done"] }> {
  const { state, profile } = await editStateOfRow(store, platform, row);
  const { edit, before, done, workspaceId } = state;
  // the vault has it already: nothing to check against the org's list of git tokens
  if (edit && done) return { edit, before: null, done };
  const { problems } = await editOfRow(store, platform, row, state, !readsOrgTokens);
  // a profile with no workspace has a problem already
  if (problems.length > 0 || !edit || !workspaceId) throw conflict(problems.join("\n"));
  await ownWorkspaceOrRefuse(store, workspaceId);
  await memberOrRefuse(store, workspaceId, row.requestedByUserId, NOT_A_MEMBER.approval);
  const offDisk = offDiskRefusal(await editOffDisk(store, profile, edit.config));
  if (offDisk) throw offDisk;
  return { edit, before, done: null };
}

/**
 * The first step of an approval: what it would send the data plane, for another admin than the one who asked. Nothing
 * is written, unless the vault already has what the request asked for: then this takes it off the queue. It reads no
 * list of git tokens, so it needs no passkey for one: the approval reads the list, and checks every org again, before
 * anything is written.
 */
export async function prepareApproval(store: RequestStore, platform: SandboxEnvironmentPlatform, userId: string, id: string): Promise<PreparedApproval> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  refuseSelfApproval(row, userId);
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  if (replacedOrg(row)) throw badRequest("This request replaces a git org's token: there is nothing to prepare, it is approved with a passkey");
  if (isEditRequest(row)) {
    const { edit, done } = await editFor(store, platform, row, false);
    return done ? { approved: await finishEdit(store, row, edit, done.approvedByUserId ?? userId, userId) } : { edit };
  }
  const approved = await finishApproved(store, row, userId);
  if (approved) return { approved };
  const { approval } = await approvalFor(store, platform, row, false);
  return { approval };
}

/**
 * Approves a request BY ID. Everything is read from the saved row and checked again, and nothing of what the browser
 * was given comes back. The data plane then checks that the admin's passkey is for exactly this approval. A request
 * that no longer passes is not approved and nothing is written.
 */
export async function approveRequest(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  who: { actor: SandboxActor; passkey: AdminPasskeyProof },
  id: string,
  plane: ApprovalPlane = defaultApprovalPlane,
): Promise<RequestView> {
  const { actor, passkey } = who;
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  refuseSelfApproval(row, actor.user);
  // already approved and off the queue: the record the data plane has, never a second approval and never an error
  if (row.status === "approved") return (await views(store, [row], actor.user))[0]!;
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  const org = replacedOrg(row);
  if (org) return approveReplacement(store, who, row, org, plane);
  if (isEditRequest(row)) return approveEdit(store, platform, who, row, plane);
  // Idempotent: never a second environment. The same approval again, with this passkey, drops what the data plane still keeps
  const finished = await finishApproved(store, row, actor.user, { platform, who, plane });
  if (finished) return finished;
  const { approval, filesFingerprint, files } = await approvalFor(store, platform, row);

  // The one approve hook. The data plane checks the admin's passkey for exactly this approval (settings, profile,
  // files, who asked) and the vault keeps it as the environment's record. It is asked once the row is deleted and the
  // audit entry written, in their transaction: nothing changes here unless it agrees. A name another approval took
  // meanwhile is refused there.
  const confirm = () => onDataPlane("approval", () => plane.approve({ actor, passkey, requestId: row.id, ...approval }));
  if (!(await store.approve({ id: row.id, audit: approvedAudit(row, actor.user, filesFingerprint, files) }, confirm))) throw conflict("Request is no longer pending");
  const approved = await store.find(id);
  if (!approved || approved.status !== "approved") throw new HttpError(502, "The data plane approved the environment but does not list it yet; refresh in a moment");
  return (await views(store, [approved], actor.user))[0]!;
}

/**
 * A replace request approved: the data plane checks the admin's passkey for exactly this request, org and box, and the
 * vault puts the new token in the old one's place. The row leaves the queue in the same transaction. Nothing says here
 * that it happened but the audit entry and the vault's version of the org's token.
 */
async function approveReplacement(store: RequestStore, who: { actor: SandboxActor; passkey: AdminPasskeyProof }, row: RequestRow, org: string, plane: ApprovalPlane): Promise<RequestView> {
  const { actor, passkey } = who;
  const audit: AuditLogEntry = {
    actorUserId: actor.user,
    eventType: "SANDBOX_ORG_TOKEN_REPLACED",
    targetId: `sandbox-environment-request:${row.id}`,
    description: `New git token for "${org}" approved`,
    metadata: { kind: "sandboxOrgToken", requestId: row.id, org, requestedByUserId: row.requestedByUserId },
  };
  const confirm = async (): Promise<void> => void (await onDataPlane("approval", () => plane.replaceToken({ actor, passkey, requestId: row.id, org })));
  if (!(await store.approve({ id: row.id, audit }, confirm))) throw conflict("Request is no longer pending");
  const approved: RequestRow = { ...row, status: "approved", reviewedByUserId: actor.user, reviewedAt: new Date() };
  return (await views(store, [approved], actor.user))[0]!;
}

/**
 * A change of a profile approved: the data plane checks the admin's passkey for exactly this edit, and the vault makes
 * it, from its own row. The request leaves the queue and the audit entry is written in the same transaction.
 */
async function approveEdit(store: RequestStore, platform: SandboxEnvironmentPlatform, who: { actor: SandboxActor; passkey: AdminPasskeyProof }, row: RequestRow, plane: ApprovalPlane): Promise<RequestView> {
  const { actor, passkey } = who;
  const { edit, before, done } = await editFor(store, platform, row);
  const confirm = () => onDataPlane("approval", () => plane.editProfile({ actor, passkey, requestId: row.id, ...edit }));
  // the vault has it: the same edit again, which the data plane answers by dropping what it still keeps for the request
  if (done) return finishEdit(store, row, edit, done.approvedByUserId ?? actor.user, actor.user, confirm);
  if (!(await store.approve({ id: row.id, audit: editedAudit(row, edit, actor.user, before) }, confirm))) throw conflict("Request is no longer pending");
  return editApproved(store, row, actor.user, actor.user);
}

/** The data plane as a download uses it; the tests give a stand-in. */
export type FilesPlane = typeof approvedEnvironmentFiles;

/** An approved request's files, for the admin whose passkey says so (the data plane checks it in the call that gives them). */
export async function downloadFiles(
  store: RequestStore,
  who: { actor: SandboxActor; passkey: AdminPasskeyProof },
  id: string,
  filesOf: FilesPlane = approvedEnvironmentFiles,
): Promise<{ row: RequestRow; files: GeneratedFile[] }> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  if (row.status !== "approved") throw notFound("This request has no files: only an approved request does");
  return { row, files: (await filesOf(who, id)).files };
}
