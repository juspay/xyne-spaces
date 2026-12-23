import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { templateRuleProblem } from "xyne-claw-shared";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import { environmentAskHash } from "xyne-claw-shared/sandbox-env/asks";
import { splitApprovedConfig } from "./approved-record.js";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import {
  approveRequest,
  downloadFiles,
  EMPTY_DISK_WARNING,
  listRequests,
  offDiskWarning,
  orgChoices,
  orgTokenList,
  orgTokensPasskeyNeeded,
  prepareApproval,
  previewOf,
  rejectRequest as reject,
  replacementBody,
  requestBody,
  requestDetail,
  SELF_APPROVAL_REFUSED,
  submitReplacement,
  submitRequest as submitSigned,
  type ApprovalPlane,
  type RequestRow,
  type RequestStore,
} from "./requests.js";
import { parseRepoSetupConfigForSave, templateDiskRecordFromRows } from "../sandbox-repo-configs.js";
import { TEST_CLAW_ORG, TEST_PLATFORM_FILE, TEST_VISIBILITY, noDiskSettings, testOrgTokenBox, testSettings } from "./test-fixtures.js";
import { DataPlaneError, type SandboxOrgToken } from "../data-plane.js";
import { HttpError } from "../http.js";
import type { SandboxEnvironmentPlatform } from "./platform.js";
import { sentHashes } from "./org-tokens.js";
import { recordingPlane } from "./stand-in-data-plane.js";
import type { AuditLogEntry } from "../../repositories/auditLogRepository.js";
import { approveTarget, APPROVE_ACTION, type Approval } from "./signed-settings.js";

/** What claw-auth logged as an error, by its component. */
const errorsLogged = vi.hoisted(() => [] as string[]);
vi.mock("../../logger.js", async (original) => {
  const actual = (await original()) as typeof import("../../logger.js");
  return {
    ...actual,
    createLogger: (component: string, traceId?: string) =>
      new Proxy(actual.createLogger(component, traceId), { get: (logger, name) => (name === "error" ? (message: string) => void errorsLogged.push(`${component}: ${message}`) : Reflect.get(logger, name)) }),
  };
});

const PLATFORM = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
/** Who acts, as the data plane names them. */
const ORG = TEST_CLAW_ORG;
const actor = (user: string, org = ORG) => ({ org, user });
/** TEST ONLY: a made-up passkey proof; the stand-in data planes here take any. */
const PASSKEY = { challenge: "test-only-challenge", assertion: { id: "test-only", clientDataJSON: "test-only", authenticatorData: "test-only", signature: "test-only" } };
/** The second step of an approval, as an admin's browser sends it. */
const approve = async (store: RequestStore, platform: SandboxEnvironmentPlatform, user: string, id: string, plane: ApprovalPlane) =>
  approveRequest(store, platform, { actor: actor(user, store.clawOrg), passkey: PASSKEY }, id, plane);
/** What the person who asks signed, for the form as it will be saved; a form that can't be saved is refused before this is read. */
const askOf = async (requestId: string, form: unknown, orgTokens: Record<string, string> = {}) => ({
  hash: await environmentAskHash({ requestId, fields: { ...(form as object), ...(Object.keys(orgTokens).length > 0 ? { orgTokens } : {}) } }).catch(() => "0".repeat(64)),
  deviceSignature: "TEST-ONLY-signature",
});
/** A request as the person's own browser sends it: with an id of its own unless `sent` names one, and signed. */
const submitRequest = async (store: RequestStore, platform: SandboxEnvironmentPlatform, user: string, form: unknown, sent: { requestId: string; tokens: Array<{ org: string; box: string; deviceSignature: string }> } | null = null, plane: ApprovalPlane = PLANE) => {
  const { requestId, tokens } = sent ?? { requestId: randomUUID(), tokens: [] };
  return submitSigned(store, platform, user, form, { actor: actor(user, store.clawOrg), requestId, ask: await askOf(requestId, form, sentHashes(tokens)), tokens }, plane);
};
/** A data plane that agrees to everything (the approval tests below check what it is asked). */
let PLANE = recordingPlane().plane;
/** The first step of an approval; `approval` is what the browser is given, when there is one to give. */
const prepare = async (store: RequestStore, platform: SandboxEnvironmentPlatform, user: string, id: string): Promise<{ approval: Approval }> => {
  const prepared = await prepareApproval(store, platform, user, id);
  if (!("approval" in prepared)) throw new Error(`TEST-ONLY: prepared ${Object.keys(prepared)[0]}`);
  return prepared;
};
/** A rejection as an admin's browser sends it: with their passkey, which the stand-in data planes here take as it is. */
const rejectRequest = (store: RequestStore, user: string, id: string, note: unknown, plane: ApprovalPlane = PLANE) => reject(store, PLATFORM, user, id, note, async () => ({ actor: actor(user, store.clawOrg), passkey: PASSKEY }), plane);
/** TEST ONLY: a git org token as a browser sends it; nothing here opens its box. */
const BOX = { box: testOrgTokenBox("new"), deviceSignature: "TEST-ONLY-signature" };
/** Each org with the hash of the box sent for it below. */
const hashesOf = (orgs: string[]): Record<string, string> => Object.fromEntries(orgs.map((org) => [org, createHash("sha256").update(testOrgTokenBox(org), "utf8").digest("hex")]));
/** The orgs of testSettings()'s two repositories. */
const ORGS = ["git.example.net/acme", "github.com/acme-org"];
const NO_CLUSTER = parseSandboxEnvironmentPlatform({ lists: TEST_PLATFORM_FILE.lists, cluster: null });

interface LiveRow {
  orgId: string;
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string;
  approvedRequestId: string;
  approvedConfig?: unknown;
  filesFingerprint: string;
  createdByUserId: string;
  updatedByUserId: string;
}

/** What the vault keeps of an approved environment (its record, files included), in memory. */
interface VaultEnvironment {
  orgId: string;
  requestId: string;
  key: string;
  workspaceId: string;
  fields: unknown;
  repos: string[];
  summaries: Array<{ path: string; sha256: string; bytes: number }>;
  files: Record<string, string>;
  filesFingerprint: string;
  requestedByUserId: string;
  approvedByUserId: string;
}

/** Which Claw org each Spaces workspace belongs to. */
const WORKSPACES: Readonly<Record<string, string>> = { ws_1: ORG, ws_2: ORG, ws_other_org: "org-other" };

/**
 * claw-auth's queue and the vault's store, in memory. `store` is the test org's (ORG), and `storeOf` another org's over the same
 * rows. `requests` holds only waiting requests (approve and reject delete
 * the row, with the audit entry, in one transaction: the data plane is asked last and nothing is kept unless it
 * agrees). `live` is every profile row (the vault's), `environments` the approved environments' records. `vault(plane)`
 * is the data plane as the tests' planes stand in for it: its approval writes the record. `failCommit` makes the next
 * approval's transaction fail after the data plane agreed (an approval cut short).
 */
function memoryStore() {
  const requests: RequestRow[] = [];
  const live: LiveRow[] = [];
  const environments: VaultEnvironment[] = [];
  const audits: AuditLogEntry[] = [];
  /**
   * `orgs`: the git orgs ORG has a token for in the vault (another Claw org has none); null: its list can't be read. `unread`: the data plane can't be asked, so nothing the vault keeps can be read.
   * `outsiders`: "<workspace>/<person>" for each person who is no member of a workspace (everyone else is a member of each).
   * `readsOrgTokens`: the request carries the admin's passkey for reading `orgs` (without it, reading is refused 403, as
   * the real store does); `listReads`: how many times `orgs` was read.
   */
  const state = {
    failCommit: false,
    failCreate: false,
    /** The next delete of a request just saved fails (saveThenKeep's, when the data plane did not keep it). */
    failDiscard: false,
    orgs: new Set(ORGS) as Set<string> | null,
    unread: false,
    outsiders: new Set<string>(),
    readsOrgTokens: true,
    listReads: 0,
    // what GitHub says, asked with no login: testSettings' github.com repository is public
    visibility: new Map(TEST_VISIBILITY) as Map<string, "public" | "private" | "unknown">,
    askedGitHub: [] as string[][],
  };
  const at = new Date("2026-12-14T11:00:00Z");
  /** Before everything the real store reads through the data plane. */
  const askVault = (): void => {
    if (state.unread) throw new HttpError(502, "sandbox profiles: the data plane could not be asked");
  };
  const asRow = (environment: VaultEnvironment): RequestRow =>
    ({
      id: environment.requestId,
      orgId: environment.orgId,
      key: environment.key,
      workspaceId: environment.workspaceId,
      fields: JSON.parse(JSON.stringify(environment.fields)),
      status: "approved",
      requestedByUserId: environment.requestedByUserId,
      reviewedByUserId: environment.approvedByUserId,
      reviewedAt: at,
      reviewNote: null,
      files: JSON.parse(JSON.stringify(environment.summaries)),
      filesFingerprint: environment.filesFingerprint,
      createdAt: at,
      updatedAt: at,
    }) as RequestRow;
  const leaveQueue = (orgId: string) => async (input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean> => {
    const index = requests.findIndex((entry) => entry.id === input.id && entry.orgId === orgId && entry.status === "pending");
    if (index < 0) return false;
    await confirm();
    if (state.failCommit) {
      state.failCommit = false;
      throw new Error("TEST-ONLY: the transaction failed after the data plane agreed");
    }
    requests.splice(index, 1);
    audits.push(input.audit);
    return true;
  };
  const storeOf = (orgId: string): RequestStore => {
    const ours = <Row extends { orgId: string }>(rows: Row[]): Row[] => rows.filter((row) => row.orgId === orgId);
    return {
      clawOrg: orgId,
      admin: actor("admin", orgId),
      get readsOrgTokens() {
        return state.readsOrgTokens;
      },
      waitingInAnyOrg: async (key) => requests.find((row) => row.key === key)?.id ?? null,
      ownsWorkspace: async (workspaceId) => WORKSPACES[workspaceId] === orgId,
      isWorkspaceMember: async (workspaceId, userId) => !state.outsiders.has(`${workspaceId}/${userId}`),
      find: async (id) => {
        const waiting = ours(requests).find((row) => row.id === id);
        if (waiting) return waiting;
        askVault();
        const environment = ours(environments).find((entry) => entry.requestId === id);
        return environment ? asRow(environment) : null;
      },
      list: async (status) => {
        const ofVault = status === undefined || status === "approved";
        if (ofVault) askVault();
        return [...(status === "approved" ? [] : ours(requests).filter((row) => !status || row.status === status).reverse()), ...(ofVault ? ours(environments).map((entry) => asRow(entry)) : [])];
      },
      create: async (data) => {
        if (state.failCreate) throw new Error("TEST-ONLY: the row could not be saved");
        const row = {
          id: data.id,
          orgId,
          key: data.key,
          workspaceId: data.workspaceId,
          fields: JSON.parse(JSON.stringify(data.fields)),
          status: "pending",
          requestedByUserId: data.requestedByUserId,
          reviewedByUserId: null,
          reviewedAt: null,
          reviewNote: null,
          files: null,
          filesFingerprint: null,
          createdAt: new Date("2026-12-14T10:00:00Z"),
          updatedAt: new Date("2026-12-14T10:00:00Z"),
        } as RequestRow;
        requests.push(row);
        return row;
      },
      discard: async (id) => {
        if (state.failDiscard) {
          state.failDiscard = false;
          throw new Error("TEST-ONLY: the row could not be deleted");
        }
        const index = requests.findIndex((entry) => entry.id === id && entry.orgId === orgId && entry.status === "pending");
        if (index < 0) return false;
        requests.splice(index, 1);
        return true;
      },
      activeForKey: async (key) => {
        const waiting = ours(requests).find((row) => row.key === key);
        if (waiting) return waiting;
        askVault();
        const environment = ours(environments).find((entry) => entry.key === key);
        return environment ? asRow(environment) : null;
      },
      approvedOf: async (id) => {
        askVault();
        const environment = ours(environments).find((entry) => entry.requestId === id);
        return environment ? asRow(environment) : null;
      },
      vaultProfiles: async () => {
        askVault();
        return { rows: ours(live).map((row) => ({ ...row, approvedConfig: row.approvedConfig ?? null, createdAt: at, updatedAt: at, generated: true, invalid: false, offMark: false })), environments: [], stored: new Map(ours(live).map((row) => [row.key, row.config as Record<string, unknown>])) };
      },
      orgTokens: async () => {
        if (!state.readsOrgTokens) throw orgTokensPasskeyNeeded();
        state.listReads += 1;
        askVault();
        if (!state.orgs) throw new HttpError(502, "git org tokens: the data plane could not be reached or failed; nothing changed");
        return orgId === ORG ? [...state.orgs].map((org) => ({ org, version: 1, requestedBy: "asker", approvedBy: "admin", approvedAt: at })) : [];
      },
      approvedInUse: async () => {
        askVault();
        return ours(environments).map((entry) => ({ repos: entry.repos, image: (entry.fields as { image: string }).image, requestedByUserId: entry.requestedByUserId }));
      },
      otherPending: async (userId, exceptId) => ours(requests).filter((row) => row.requestedByUserId === userId && row.id !== exceptId).length,
      workspacePlace: async (workspaceId) => (workspaceId === "ws_1" && orgId === ORG ? { name: "Acme", member: true, role: "ADMIN" } : null),
      reject: leaveQueue(orgId),
      approve: leaveQueue(orgId),
      people: async (ids) => ids.filter((id) => id !== "ghost").map((id) => ({ id, name: `Name of ${id}`, email: `${id}@example.com` })),
      // every org's: a name is taken once in the cluster
      profilesOfEveryOrg: async () => {
        askVault();
        return live.map((row) => ({ key: row.key, template: (row.config as { template?: string }).template ?? null }));
      },
      // the real record: the code's profiles plus the rows, read the way the signer reads them
      diskRecord: async () => {
        askVault();
        return templateDiskRecordFromRows(orgId, live);
      },
      repoVisibility: async (repos) => {
        state.askedGitHub.push([...repos]);
        return new Map(repos.filter((repo) => repo.startsWith("github.com/")).map((repo) => [repo, state.visibility.get(repo) ?? "unknown"]));
      },
    };
  };
  const store = storeOf(ORG);
  /**
   * The data plane: `plane`'s answer, and on an approval it agrees to, the vault keeps the row (sandbox_profiles.rs):
   * the config as sent, the files, and their fingerprint (SHA-256 of their canonical JSON). What claw-auth needs back
   * is in the config (approved-record.ts), read from it as the profile store reads the vault's summary.
   */
  const vault = (plane: ApprovalPlane): ApprovalPlane => ({
    ...plane,
    approve: async (input) => {
      await plane.approve(input);
      const { settings, config, files, requestedBy } = input;
      if (input.actor.user === requestedBy) throw new DataPlaneError(403, "data plane 403", "self-approval: the person who asked for this environment can't approve it");
      // the same request approved again: the record it has
      if (environments.some((entry) => entry.requestId === input.requestId)) return;
      if (live.some((row) => row.key === settings.environment)) throw new DataPlaneError(409, "data plane 409", "profile-exists: an existing profile is never replaced; a new environment needs another name");
      if (Object.keys(settings.orgTokens ?? {}).some((org) => state.orgs?.has(org))) throw new DataPlaneError(409, "data plane 409", "org-token-exists: settings.orgTokens[0] already has a token; replace it instead");
      for (const org of Object.keys(settings.orgTokens ?? {})) state.orgs?.add(org);
      const kept = splitApprovedConfig(JSON.parse(JSON.stringify(config)));
      const filesFingerprint = createHash("sha256").update(canonicalJson(files), "utf8").digest("hex");
      environments.push({
        orgId: input.actor.org,
        requestId: input.requestId,
        key: settings.environment,
        workspaceId: settings.workspaceId,
        fields: kept.record!.fields,
        repos: settings.repos.map((entry) => entry.repo),
        summaries: kept.record!.files,
        files: { ...files },
        filesFingerprint,
        requestedByUserId: requestedBy,
        approvedByUserId: input.actor.user,
      });
      live.push({
        orgId: input.actor.org,
        key: settings.environment,
        config: kept.config,
        enabled: true,
        workspaceId: settings.workspaceId,
        approvedRequestId: input.requestId,
        approvedConfig: kept.config,
        filesFingerprint,
        createdByUserId: input.actor.user,
        updatedByUserId: input.actor.user,
      });
    },
  });
  /** An approved environment's files with their text, as the vault keeps them. */
  const filesOf = (requestId: string) =>
    Object.entries(environments.find((entry) => entry.requestId === requestId)?.files ?? {}).map(([path, content]) => ({ path, content, sha256: createHash("sha256").update(content, "utf8").digest("hex") }));
  return { store, storeOf, requests, live, environments, audits, state, vault, filesOf };
}

describe("sandbox environment requests", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });

  it("saves a submit as a pending request and leaves the live table alone", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-api" }));
    await submitRequest(db.store, PLATFORM, "other", testSettings({ name: "acme-docs" }));
    expect(first).toMatchObject({ name: "acme-web", status: "pending", workspaceId: "ws_1", files: null });
    expect(first.requestedBy).toEqual({ id: "asker", name: "Name of asker", email: "asker@example.com" });
    expect(db.requests).toHaveLength(3);
    expect(db.live).toEqual([]);
  });

  it("can be submitted before the cluster values are filled in, but not approved", async () => {
    const request = await submitRequest(db.store, NO_CLUSTER, "asker", testSettings());
    const detail = await requestDetail(db.store, NO_CLUSTER, request.id, "admin");
    expect(detail.preview).toMatchObject({ ok: false });
    await expect(approve(db.store, NO_CLUSTER, "admin", request.id, db.vault(PLANE))).rejects.toThrow("cluster values");
    expect(db.live).toEqual([]);
    expect(db.requests[0]!.status).toBe("pending");
  });

  it("takes a request with no site at all, and signs which of the two networks it has", async () => {
    for (const network of ["none", "package-sites"] as const) {
      const fresh = memoryStore();
      const request = await submitRequest(fresh.store, PLATFORM, "asker", testSettings({ network }));
      const { approval } = await prepare(fresh.store, PLATFORM, "admin", request.id);
      expect([approval.settings.network, "internetDomains" in approval.settings]).toEqual([network, false]);
      await expect(approve(fresh.store, PLATFORM, "admin", request.id, fresh.vault(PLANE))).resolves.toMatchObject({ status: "approved" });
    }
  });

  it("refuses a typed site, when the request is sent and again when it is approved", async () => {
    const typed = { internet: { packageManagers: true, domains: ["packages.example.com"] } };
    await expect(submitRequest(db.store, PLATFORM, "asker", { ...testSettings(), ...typed })).rejects.toThrow("Unrecognized key");
    expect(db.requests).toEqual([]);
    // a request of the old form that still waits: the approval reads it again, refuses, and writes nothing
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const { network: _network, ...old } = testSettings();
    db.requests[0]!.fields = { ...old, ...typed } as RequestRow["fields"];
    expect((await requestDetail(db.store, PLATFORM, request.id, "admin")).preview).toMatchObject({ ok: false });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("network");
    expect([db.environments, db.requests[0]!.status]).toEqual([[], "pending"]);
  });

  it("refuses settings that break a rule, and saves nothing", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", { ...testSettings(), namespace: "kube-system" })).rejects.toThrow("Unrecognized key");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ env: [{ name: "HTTPS_PROXY", value: "x" }] }))).rejects.toThrow("kept for the platform");
    await expect(submitRequest(db.store, PLATFORM, "asker", undefined)).rejects.toThrow();
    expect(db.requests).toEqual([]);
  });

  it("refuses a name that is taken: by a waiting request, by an approved one, by a live row", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await expect(submitRequest(db.store, PLATFORM, "other", testSettings())).rejects.toThrow('a request for "acme-web" is already waiting for review');
    await approve(db.store, PLATFORM, "admin", first.id, db.vault(PLANE));
    await expect(submitRequest(db.store, PLATFORM, "other", testSettings())).rejects.toThrow('the name "acme-web" is already taken');
  });

  it("deletes the row when a request is rejected, with the audit entry (workspace and reason), and frees the name", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const rejected = await rejectRequest(db.store, "admin", first.id, "  use the shared environment  ");
    expect(rejected).toMatchObject({ status: "rejected", reviewNote: "use the shared environment", files: null });
    expect(rejected.reviewedBy).toEqual({ id: "admin", name: "Name of admin", email: "admin@example.com" });
    expect(db.requests).toEqual([]);
    expect(db.audits).toEqual([
      {
        actorUserId: "admin",
        eventType: "SANDBOX_ENVIRONMENT_REJECTED",
        targetId: `sandbox-environment-request:${first.id}`,
        description: 'Sandbox environment "acme-web" rejected',
        metadata: { kind: "sandboxEnvironmentRequest", requestId: first.id, name: "acme-web", workspaceId: "ws_1", requestedByUserId: "asker", reason: "use the shared environment" },
      },
    ]);
    expect(db.live).toEqual([]);
    await expect(approve(db.store, PLATFORM, "admin", first.id, db.vault(PLANE))).rejects.toThrow("Request not found");
    await expect(rejectRequest(db.store, "admin", first.id, null)).rejects.toThrow("Request not found");
    expect((await submitRequest(db.store, PLATFORM, "asker", testSettings())).status).toBe("pending");
    expect(db.live).toEqual([]);
  });

  it("approves by id: writes the live row, keeps the files, and gives the port", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const preview = (await requestDetail(db.store, PLATFORM, request.id, "admin")).preview;
    const approved = await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));

    expect(approved).toMatchObject({ status: "approved" });
    expect(approved.files!.map((file) => file.path)).toContain("acme-web/k8s/golden/sandboxes/SandboxTemplate.acme-web-workspace-template.yaml");
    // the saved copy is the one that was shown before approval: same request, same bytes
    expect(preview).toMatchObject({ ok: true });
    expect(preview?.ok ? preview.files : []).toEqual(db.filesOf(request.id));

    expect(db.live).toHaveLength(1);
    expect(db.live[0]).toMatchObject({
      key: "acme-web",
      workspaceId: "ws_1",
      approvedRequestId: request.id,
      filesFingerprint: approved.filesFingerprint,
      createdByUserId: "admin",
      updatedByUserId: "admin",
    });
    expect(db.live[0]!.config).toMatchObject({ template: "acme-web-workspace-template", repoUrl: "ssh://git@ssh.git.example.net/acme/web.git" });
    expect(db.live[0]!.config).not.toHaveProperty("workspaceId");
    expect((await requestDetail(db.store, PLATFORM, request.id, "admin")).preview).toBeNull();
  });

  it("approves once: approving again gives the same environment, never a second record or an error", async () => {
    const dp = recordingPlane();
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const first = await approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane));
    expect(db.requests).toEqual([]);
    expect(db.audits.map((entry) => entry.eventType)).toEqual(["SANDBOX_ENVIRONMENT_APPROVED"]);
    const again = await approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane));
    expect(again).toEqual(first);
    expect(dp.calls.filter((call) => call.op === "approve")).toHaveLength(1);
    expect([db.live.length, db.environments.length, db.audits.length]).toEqual([1, 1, 1]);
  });

  it("finishes an approval cut short after the data plane agreed: the row goes, and the same approval goes to the data plane again with the finishing admin's passkey, never a second environment", async () => {
    const dp = recordingPlane();
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.state.failCommit = true;
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toThrow("transaction failed");
    // the vault has the record, claw-auth's row is still waiting
    expect([db.environments.length, db.requests.length]).toEqual([1, 1]);
    // a rejection now is refused: the data plane has a record for this request
    await expect(rejectRequest(db.store, "admin", request.id, "no")).rejects.toMatchObject({ status: 409 });
    const done = await approve(db.store, PLATFORM, "other-admin", request.id, db.vault(dp.plane));
    expect(done).toMatchObject({ id: request.id, status: "approved" });
    // the entry names the admin whose passkey approved it, not the one who finished it
    expect(db.audits.at(-1)).toMatchObject({ eventType: "SANDBOX_ENVIRONMENT_APPROVED", actorUserId: "admin" });
    // the same approval, the one the vault has, so that the data plane drops what it may still keep for the request
    expect(dp.calls.map((call) => call.op)).toEqual(["approve", "approve"]);
    const [first, again] = dp.calls.map((call) => call.input as Parameters<ApprovalPlane["approve"]>[0]);
    expect([again!.actor, { ...again!, actor: first!.actor }]).toEqual([actor("other-admin"), first]);
    expect([db.environments.length, db.requests.length, db.audits.length]).toEqual([1, 0, 1]);
  });

  it("checks the saved settings again at approval", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    // the row changed after it was submitted (it should not be able to; approval does not rely on that)
    (db.requests[0]!.fields as Record<string, unknown>)["env"] = [{ name: "GIT_CONFIG_COUNT", value: "0" }];
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("kept for the platform");
    (db.requests[0]!.fields as Record<string, unknown>)["env"] = [];
    (db.requests[0]!.fields as Record<string, unknown>)["name"] = "other-name";
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("does not match its own settings");
    expect(db.live).toEqual([]);
    expect(db.requests[0]!.status).toBe("pending");
  });

  it("refuses a repository on a git host the gateway does not serve, when it is sent and again at approval", async () => {
    const repos = [{ url: "https://gitlab.example.org/acme/web.git", branch: "main", access: "r" as const }];
    const refusal = /the git gateway (doesn't|does not) serve gitlab\.example\.org/;
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ repos }))).rejects.toThrow(refusal);
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.state.orgs!.add("gitlab.example.org/acme");
    (db.requests[0]!.fields as Record<string, unknown>)["repos"] = repos;
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow(refusal);
    expect(db.live).toEqual([]);
  });

  it("takes a private and a Bitbucket repository: neither is on the builder's list or the disk, and the approver reads which", async () => {
    db.state.visibility = new Map([["github.com/acme-org/shared-lib", "private"]]);
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const { preview } = await requestDetail(db.store, PLATFORM, request.id, "admin");
    if (!preview?.ok) throw new Error(`TEST-ONLY: no files: ${JSON.stringify(preview)}`);
    expect(preview.offDisk).toEqual([
      { repo: "git.example.net/acme/web", folder: "web", reason: "not-github" },
      { repo: "github.com/acme-org/shared-lib", folder: "shared", reason: "private" },
    ]);
    const job = preview.files.find((file) => file.path.endsWith("Job.acme-web-golden-builder.yaml"))!.content;
    expect(job).not.toMatch(/acme-org|acme\/web/);
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    expect(db.requests).toEqual([]);
  });

  it("warns, and never refuses, when no repository of a request can be on the disk: the form and the approval screen say its disk is empty", async () => {
    const urls = testSettings().repos.map((repo) => repo.url);
    // the shared library is public on GitHub, so it goes on the disk
    expect((await orgChoices(db.store, PLATFORM, urls)).emptyDisk).toBeNull();
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const shown = await requestDetail(db.store, PLATFORM, first.id, "admin");
    expect(shown.preview).toMatchObject({ ok: true, emptyDisk: null });
    await rejectRequest(db.store, "admin", first.id, null);
    // while GitHub says nothing of it, it may yet go on the disk
    db.state.visibility = new Map();
    expect((await orgChoices(db.store, PLATFORM, urls)).emptyDisk).toBeNull();
    // private on GitHub, and the other one on a Bitbucket server: nothing can go on the disk
    db.state.visibility = new Map([["github.com/acme-org/shared-lib", "private"]]);
    expect((await orgChoices(db.store, PLATFORM, urls)).emptyDisk).toBe(EMPTY_DISK_WARNING);
    // a profile's new repositories are never on a disk: nothing is said of one
    expect((await orgChoices(db.store, PLATFORM, urls, true)).emptyDisk).toBeNull();
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const { preview } = await requestDetail(db.store, PLATFORM, request.id, "admin");
    expect(preview).toMatchObject({ ok: true, emptyDisk: EMPTY_DISK_WARNING });
    // the files are made as for any other list: the disk is still made, with no repository on it
    if (!preview?.ok) throw new Error(`TEST-ONLY: no files: ${JSON.stringify(preview)}`);
    expect(preview.files.some((file) => file.path.endsWith("PersistentVolumeClaim.acme-web-golden-pvc.yaml"))).toBe(true);
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    expect(db.requests).toEqual([]);
  });

  it("refuses, when it is sent, an install step and extra build commands for a repository the builder leaves off the disk", async () => {
    // the main repository is on a Bitbucket server
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps: [{ type: "install", packages: ["."] }] }))).rejects.toMatchObject({
      status: 400,
      message: "steps.0: installs packages in web, which is not on the disk (it is on git.example.net, not on GitHub). Packages are installed only for a repository on the disk; remove this step",
    });
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ extraBuildCommands: "npm run build" }))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("extraBuildCommands: they run in the main repository, which is not on the disk") });
    expect(db.requests).toEqual([]);
    // GitHub is asked only for a request that has either
    db.state.askedGitHub = [];
    await submitRequest(db.store, PLATFORM, "asker", testSettings());
    expect(db.state.askedGitHub).toEqual([]);
  });

  it("with no pre-built disk, sends an install step for any repository and asks GitHub nothing; with a disk the same step is still refused", async () => {
    const steps = [{ type: "install" as const, packages: ["."] }, { type: "install" as const, packages: ["../shared"], cmd: "pnpm install" }];
    db.state.askedGitHub = [];
    db.state.visibility = new Map([["github.com/acme-org/shared-lib", "private"]]);
    const sent = await submitRequest(db.store, PLATFORM, "asker", noDiskSettings({ steps }));
    expect(sent).toMatchObject({ status: "pending" });
    expect(db.state.askedGitHub).toEqual([]);
    await rejectRequest(db.store, "admin", sent.id, null);
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps }))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("steps.0: installs packages in web, which is not on the disk") });
  });

  it("with no pre-built disk, refuses extra build commands and a disk size, and saves nothing", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", noDiskSettings({ extraBuildCommands: "npm run build" }))).rejects.toMatchObject({
      status: 400,
      message: "extraBuildCommands: they run only in the builder of a pre-built disk, and this request does not pre-build one; run the command in a boot step, or pre-build a disk",
    });
    await expect(submitRequest(db.store, PLATFORM, "asker", noDiskSettings({ diskSize: "60Gi" }))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("diskSize: only a pre-built disk has a size") });
    expect(db.requests).toEqual([]);
  });

  it("with no pre-built disk, shows four files and nothing about a disk, approves them without asking GitHub, and keeps the choice out of the fields", async () => {
    db.state.askedGitHub = [];
    // GitHub says nothing: with no disk, nothing waits for it
    db.state.visibility = new Map();
    const request = await submitRequest(db.store, PLATFORM, "asker", noDiskSettings());
    const { preview } = await requestDetail(db.store, PLATFORM, request.id, "admin");
    if (!preview?.ok) throw new Error(`TEST-ONLY: no files: ${JSON.stringify(preview)}`);
    expect(preview.files.map((file) => file.path)).toEqual([
      "acme-web/apply-notes.md",
      "acme-web/k8s/golden/sandboxes/ConfigMap.prebake-acme-web.yaml",
      "acme-web/k8s/golden/sandboxes/SandboxTemplate.acme-web-workspace-template.yaml",
      "acme-web/k8s/golden/sandboxes/SandboxWarmPool.acme-web-warmpool.yaml",
    ]);
    expect([preview.offDisk, preview.emptyDisk]).toEqual([[], null]);
    const approved = await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    expect(approved).toMatchObject({ status: "approved" });
    expect(db.filesOf(request.id)).toEqual(preview.files);
    expect(db.environments[0]!.fields).toEqual(noDiskSettings());
    expect(db.environments[0]!.fields).not.toHaveProperty("prebuildDisk");
    expect(db.state.askedGitHub).toEqual([]);
  });

  it("with a pre-built disk, keeps prebuildDisk and the disk size in the request's fields and in the approved record", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    expect(request.fields).toMatchObject({ prebuildDisk: true, diskSize: "60Gi" });
    const prepared = await prepare(db.store, PLATFORM, "admin", request.id);
    expect((prepared.approval.config as { approvedRequest: { fields: unknown } }).approvedRequest.fields).toMatchObject({ prebuildDisk: true, diskSize: "60Gi" });
    expect(JSON.stringify(prepared.approval.settings)).not.toContain("prebuildDisk");
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    expect(db.environments[0]!.fields).toMatchObject({ prebuildDisk: true, diskSize: "60Gi" });
    expect(db.filesOf(request.id).map((file) => file.path)).toContain("acme-web/k8s/bake/sandboxes/PersistentVolumeClaim.acme-web-golden-pvc.yaml");
  });

  it("answers a request whose install step only GitHub's missing answer refuses with 503, try again, as the approval does", async () => {
    const steps = [{ type: "install" as const, packages: ["../shared"] }];
    db.state.visibility = new Map();
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps }))).rejects.toMatchObject({
      status: 503,
      message: "GitHub did not say whether github.com/acme-org/shared-lib is public, so this can't be checked yet; try again in a few minutes",
    });
    // a problem that stays whatever GitHub says is a 400, with every problem
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps: [...steps, { type: "install", packages: ["."] }] }))).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining("steps.1: installs packages in web, which is not on the disk (it is on git.example.net, not on GitHub)"),
    });
    expect(db.requests).toEqual([]);
    // once GitHub says it is public, it is sent
    db.state.visibility = new Map(TEST_VISIBILITY);
    expect(await submitRequest(db.store, PLATFORM, "asker", testSettings({ steps }))).toMatchObject({ status: "pending" });
  });

  it("asks GitHub only once the workspace is one of the org's and the person who asks is a member of it", async () => {
    const steps = [{ type: "install" as const, packages: ["../shared"] }];
    db.state.askedGitHub = [];
    db.state.outsiders.add("ws_1/asker");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps }))).rejects.toThrow("you are not a member of this workspace");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps, workspaceId: "ws_other_org" }))).rejects.toThrow("not a workspace of your organization");
    expect(db.state.askedGitHub).toEqual([]);
    db.state.outsiders.clear();
    await submitRequest(db.store, PLATFORM, "asker", testSettings({ steps }));
    expect(db.state.askedGitHub).toEqual([["git.example.net/acme/web", "github.com/acme-org/shared-lib"]]);
  });

  it("makes no files while GitHub has not said whether a repository is public: the preview and the approval say to try again", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.state.visibility = new Map();
    const { preview } = await requestDetail(db.store, PLATFORM, request.id, "admin");
    expect(preview).toEqual({ ok: false, problems: [expect.stringContaining("GitHub did not say whether github.com/acme-org/shared-lib is public")] });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toMatchObject({ status: 503, message: expect.stringContaining("try again in a few minutes") });
    expect(db.live).toEqual([]);
    db.state.visibility = new Map(TEST_VISIBILITY);
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
  });

  it("gives files only for an approved request, and hands the admin's passkey on to the call that gives them", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const who = { actor: actor("admin"), passkey: PASSKEY };
    const asked: unknown[] = [];
    const filesOf = async (...args: unknown[]) => {
      asked.push(args);
      return { key: "acme-web", files: db.filesOf(request.id), filesFingerprint: "f" };
    };
    await expect(downloadFiles(db.store, who, request.id, filesOf)).rejects.toThrow("only an approved request");
    await expect(downloadFiles(db.store, who, "nope", filesOf)).rejects.toThrow("Request not found");
    expect(asked).toEqual([]);
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    expect((await downloadFiles(db.store, who, request.id, filesOf)).files).toEqual(db.filesOf(request.id));
    expect(asked).toEqual([[who, request.id]]);
    await expect(requestDetail(db.store, PLATFORM, "nope", "admin")).rejects.toThrow("Request not found");
  });

  it("lists requests newest first with who asked, also when that person is gone", async () => {
    await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await submitRequest(db.store, PLATFORM, "ghost", testSettings({ name: "acme-api" }));
    const list = await listRequests(db.store, "admin");
    expect(list.map((entry) => entry.name)).toEqual(["acme-api", "acme-web"]);
    expect(list[0]!.requestedBy).toEqual({ id: "ghost", name: null, email: null });
    expect(await listRequests(db.store, "admin", "approved")).toEqual([]);
  });
});

describe("no self-approval: another org admin approves", () => {
  let db: ReturnType<typeof memoryStore>;
  let dp: ReturnType<typeof recordingPlane>;

  beforeEach(() => {
    db = memoryStore();
    dp = recordingPlane();
  });

  it("refuses the admin who asked for it: 403, the row stays pending, nothing is asked of the data plane or written", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const before = { requests: structuredClone(db.requests), live: structuredClone(db.live), environments: structuredClone(db.environments), audits: structuredClone(db.audits) };
    await expect(approve(db.store, PLATFORM, "asker", request.id, db.vault(dp.plane))).rejects.toMatchObject({
      status: 403,
      message: SELF_APPROVAL_REFUSED,
    });
    expect(dp.calls).toEqual([]);
    expect(db.requests).toEqual(before.requests);
    expect(db.requests.map((row) => row.status)).toEqual(["pending"]);
    expect(db.live).toEqual(before.live);
    expect(db.environments).toEqual(before.environments);
    expect(db.audits).toEqual(before.audits);
    expect((await requestDetail(db.store, PLATFORM, request.id, "asker")).requestedByYou).toBe(true);
  });

  it("refuses the requester even when the data plane already has the environment (an approval cut short): the row is not taken off the queue", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.state.failCommit = true;
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toThrow("transaction failed");
    const calls = dp.calls.length;
    await expect(approve(db.store, PLATFORM, "asker", request.id, db.vault(dp.plane))).rejects.toMatchObject({ status: 403 });
    expect(dp.calls).toHaveLength(calls);
    expect(db.requests.map((row) => row.status)).toEqual(["pending"]);
  });

  it("approves for a different admin of the org", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    expect((await requestDetail(db.store, PLATFORM, request.id, "admin")).requestedByYou).toBe(false);
    const approved = await approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane));
    expect(approved.status).toBe("approved");
    expect(approved.requestedByYou).toBe(false);
    expect(dp.calls.map((call) => call.op)).toEqual(["approve"]);
    expect(db.requests).toEqual([]);
  });

  it("lets the requester reject (withdraw) their own request", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const rejected = await rejectRequest(db.store, "asker", request.id, "not needed after all");
    expect(rejected.status).toBe("rejected");
    expect(rejected.requestedByYou).toBe(true);
    expect(db.requests).toEqual([]);
    expect(db.audits.map((entry) => [entry.eventType, entry.actorUserId])).toEqual([["SANDBOX_ENVIRONMENT_REJECTED", "asker"]]);
  });

  it("tells each viewer whether they asked: in the list, the detail and the submit's answer", async () => {
    const submitted = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    expect(submitted.requestedByYou).toBe(true);
    expect((await listRequests(db.store, "asker")).map((entry) => entry.requestedByYou)).toEqual([true]);
    expect((await listRequests(db.store, "admin")).map((entry) => entry.requestedByYou)).toEqual([false]);
  });
});

describe("the security rules of a request", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });
  const liveRow = (key: string, template: string): LiveRow => ({
    orgId: ORG,
    key,
    config: { slug: `${key}-setup`, name: key, template, repoUrl: "https://github.com/other-org/other.git", steps: [] },
    enabled: true,
    workspaceId: "ws_other",
    approvedRequestId: `req-${key}`,
    filesFingerprint: "",
    createdByUserId: "someone",
    updatedByUserId: "someone",
  });
  // built here so that no line of this file looks like a real token
  const tokenLike = ["gh", "p_"].join("") + "b".repeat(30);

  it("a name is taken once, across every workspace: an existing folder, a template that holds no code, another environment's template or a copy of it", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "legacy-app" }))).rejects.toThrow("already has a folder in the deploy repo");
    // "kata" would name its template kata-workspace-template: the plain one, which any sandbox with no profile may start on
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "kata" }))).rejects.toThrow("holds no code");
    db.live.push(liveRow("their-profile", "acme-web-workspace-template"));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings())).rejects.toThrow("the template of an existing environment");
    db.live.length = 0;
    db.live.push(liveRow("their-copy", "acme-web-workspace-template-b"));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings())).rejects.toThrow("or a copy of it");
    expect(db.requests).toEqual([]);
  });

  it.each(["lotus", "lamf", "agent-workspace", "video-studio", "generated-environments", "euler", "upi", "credit", "xyne-cli", "hyperswitch"])(
    "refuses %s: an environment set up by hand, a folder in the deploy repo, or a template that has rotation copies",
    async (name) => {
      await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name }))).rejects.toThrow(`"${name}"`);
      expect(db.requests).toEqual([]);
    },
  );

  it("checks the name again at approval: a name taken while the request waited is not approved", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.live.push(liveRow("late", "acme-web-workspace-template"));
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("the template of an existing environment");
    expect(db.requests[0]!.status).toBe("pending");
    expect(db.live).toHaveLength(1);
  });

  it("an approved environment is the record for its own template, so a change of it passes the template rule", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    const record = templateDiskRecordFromRows(ORG, db.live, {});
    expect(Object.keys(record)).toEqual(["acme-web (approved request)"]);
    expect(templateRuleProblem(record, db.live[0]!.config as never, "acme-web")).toBeNull();
  });

  it("another profile cannot use that template without listing everything on its disk", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    const record = templateDiskRecordFromRows(ORG, db.live, {});
    const theirs = { slug: "theirs-setup", name: "Theirs", template: "acme-web-workspace-template", repoUrl: "https://github.com/other-org/other.git", steps: [] };
    const problem = templateRuleProblem(record, theirs, "theirs");
    expect(problem).toContain("not on this profile's list");
    expect(problem).toContain("github.com/acme-org/shared-lib");
  });

  it("a change that drops a repository from an approved environment would be refused by the template rule too", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    const row = db.live[0]!;
    const { auxRepos: _dropped, ...smaller } = row.config as Record<string, unknown>;
    // the check of a change (profile-edits.ts)
    const save = parseRepoSetupConfigForSave(smaller, "acme-web", templateDiskRecordFromRows(ORG, db.live, {}));
    expect(save).toMatchObject({ ok: false });
    expect(save.ok ? "" : save.error).toContain("github.com/acme-org/shared-lib");
  });

  it("an approved row puts only its own derived template on record, and only what was approved", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    const row = db.live[0]!;
    // the live settings do not count: a row edited by some other way does not change what its disk is held to
    const edited = { ...row, config: { ...(row.config as object), repoUrl: "https://github.com/other-org/other.git", auxRepos: [] } };
    expect(templateDiskRecordFromRows(ORG, [edited], {})).toEqual(templateDiskRecordFromRows(ORG, [row], {}));
    // a record that names another environment's template is no record at all
    const foreign = { ...row, approvedConfig: { ...(row.approvedConfig as object), template: "lotus-workspace-template" } };
    expect(templateDiskRecordFromRows(ORG, [foreign], {})).toEqual({});
    expect(templateDiskRecordFromRows(ORG, [{ ...row, approvedConfig: null }], {})).toEqual({});
  });

  it("refuses a secret in the build commands or a boot step, without repeating it", async () => {
    const inCommands = submitRequest(db.store, PLATFORM, "asker", testSettings({ extraBuildCommands: `npm config set //registry.example.org/:_authToken ${tokenLike}` }));
    await expect(inCommands).rejects.toThrow("extraBuildCommands: looks like it holds a secret");
    await expect(inCommands).rejects.not.toThrow(tokenLike);
    const inStep = submitRequest(db.store, PLATFORM, "asker", testSettings({ steps: [{ type: "run", label: "pull", cmd: `git pull ${["https://someone", "notarealpassword@example.com/x.git"].join(":")}` }] }));
    await expect(inStep).rejects.toThrow("steps.0: looks like it holds a secret");
    expect(db.requests).toEqual([]);
  });
});

describe("a read and write repository's branches to push", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });
  const [web, shared] = testSettings().repos as [ReturnType<typeof testSettings>["repos"][number], ReturnType<typeof testSettings>["repos"][number]];
  const withPush = (webPush: unknown, sharedOver: Record<string, unknown> = {}) => testSettings({ repos: [{ ...web, push: webPush as string[] }, { ...shared, ...sharedOver }] });

  it("are sent to the data plane with the approval, on the signed list in place of claw/*; none or an empty list leaves it out", async () => {
    const named = await submitRequest(db.store, PLATFORM, "asker", withPush(["claw/*", "dev", "fix/*"]));
    expect((await prepare(db.store, PLATFORM, "admin", named.id)).approval.settings.repos).toEqual([
      { repo: "git.example.net/acme/web", access: "rw", push: ["claw/*", "dev", "fix/*"] },
      { repo: "github.com/acme-org/shared-lib", access: "r" },
    ]);
    const empty = await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-api", repos: [{ ...web, push: [] }, shared] }));
    expect((await prepare(db.store, PLATFORM, "admin", empty.id)).approval.settings.repos).toEqual([
      { repo: "git.example.net/acme/web", access: "rw" },
      { repo: "github.com/acme-org/shared-lib", access: "r" },
    ]);
  });

  it.each([
    ["every branch", ["*"], /repos\.0\.push\.0: must be a branch name such as "dev"/],
    ["main", ["main"], /repos\.0\.push\.0: must be a branch name/],
    ["master", ["master"], /repos\.0\.push\.0: must be a branch name/],
    ["release*", ["release*"], /repos\.0\.push\.0: must be a branch name/],
    ["Release-2", ["dev", "Release-2"], /repos\.0\.push\.1: must be a branch name/],
    ["a tag", ["refs/tags/v1"], /repos\.0\.push\.0: must be a branch name/],
    ["33 branches", Array.from({ length: 33 }, (_, i) => `team/${i}`), /repos\.0\.push: at most 32 branches/],
    ["one branch twice", ["dev", "dev"], /repos\.0\.push\.1: is in the list twice/],
  ])("refuses %s at Send, saves nothing and keeps nothing at the data plane", async (_what, push, reason) => {
    const dp = recordingPlane();
    await expect(submitRequest(db.store, PLATFORM, "asker", withPush(push), null, dp.plane)).rejects.toThrow(reason);
    expect([db.requests, dp.calls]).toEqual([[], []]);
  });

  it("refuses a list on a read only repository at Send", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ repos: [web, { ...shared, push: ["dev"] }] }))).rejects.toThrow(/repos\.1\.push: a read-only repository is never pushed to/);
    expect(db.requests).toEqual([]);
  });

  it.each([
    ["every branch", { push: ["*"] }],
    ["main", { push: ["main"] }],
    ["master", { push: ["master"] }],
    ["release*", { push: ["release*"] }],
    ["Release-2", { push: ["Release-2"] }],
    ["a tag", { push: ["refs/tags/v1"] }],
    ["33 branches", { push: Array.from({ length: 33 }, (_, i) => `team/${i}`) }],
    ["a list on a read only repository", { access: "r", push: ["dev"] }],
  ])("refuses %s at approval, in a saved request the checks at Send never saw: nothing is prepared or approved", async (_what, over) => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    // as if the row had been written some other way
    const row = db.requests[0]!;
    const fields = row.fields as ReturnType<typeof testSettings>;
    row.fields = { ...fields, repos: [{ ...fields.repos[0]!, ...over }, fields.repos[1]!] } as never;
    const dp = recordingPlane();
    await expect(prepare(db.store, PLATFORM, "admin", request.id)).rejects.toThrow();
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toThrow();
    expect([dp.calls, db.environments, db.requests.length]).toEqual([[], [], 1]);
  });
});

describe("an approval through the data plane", () => {
  let db: ReturnType<typeof memoryStore>;
  let dp: ReturnType<typeof recordingPlane>;

  beforeEach(() => {
    db = memoryStore();
    dp = recordingPlane();
  });

  it("approves with the admin's passkey exactly what its preparation gave the admin's browser", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const { approval } = await prepare(db.store, PLATFORM, "admin", request.id);
    // nothing is written by the first step
    expect([dp.calls, db.environments, db.requests.length]).toEqual([[], [], 1]);
    expect(Object.keys(approval).sort()).toEqual(["config", "files", "requestedBy", "settings"]);
    expect(approval.settings).toEqual({
      environment: "acme-web",
      workspaceId: request.workspaceId,
      requestId: request.id,
      // each with the access its request gives it: what the admin's passkey approves
      repos: [
        { repo: "git.example.net/acme/web", access: "rw" },
        { repo: "github.com/acme-org/shared-lib", access: "r" },
      ],
      network: "package-sites",
    });
    expect(approval.requestedBy).toBe("asker");
    const { config, record } = splitApprovedConfig(approval.config);
    expect(config).toMatchObject({ template: "acme-web-workspace-template" });
    expect(record).toEqual({
      fields: testSettings(),
      files: Object.entries(approval.files).map(([path, text]) => ({ path, sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text) })),
    });
    const approved = await approveRequest(db.store, PLATFORM, { actor: actor("admin"), passkey: PASSKEY }, request.id, db.vault(dp.plane));
    // the one approve hook: the passkey, and the same approval, flat
    expect(dp.calls).toEqual([{ op: "approve", input: { actor: actor("admin"), passkey: PASSKEY, requestId: request.id, ...approval } }]);
    // the admin's browser hashes what it was given into the passkey's target; the data plane hashes what it is sent
    const { actor: _actor, passkey: _passkey, requestId: _requestId, ...sent } = dp.calls[0]!.input as Parameters<ApprovalPlane["approve"]>[0];
    expect(approveTarget(sent)).toBe(approveTarget(approval));
    expect(APPROVE_ACTION).toBe("sandbox-env-approve");
    // the audit entry has the fingerprint the vault lists
    expect(db.audits.at(-1)!.metadata).toMatchObject({ filesFingerprint: approved.filesFingerprint, files: record!.files });
    expect(approved).toMatchObject({ files: record!.files });
    expect(db.requests).toEqual([]);
  });

  it("prepares nothing for the admin who asked, or once the request is gone", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await expect(prepare(db.store, PLATFORM, "asker", request.id)).rejects.toMatchObject({ status: 403, message: SELF_APPROVAL_REFUSED });
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane));
    await expect(prepare(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("not pending");
    await expect(prepare(db.store, PLATFORM, "admin", "nope")).rejects.toThrow("Request not found");
  });

  it("writes nothing when the data plane refuses the approval (a passkey for other settings), and keeps the request pending", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const refusing = recordingPlane({ approve: new DataPlaneError(403, "data plane 403: challenge-wrong-action", "challenge-wrong-action") });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(refusing.plane))).rejects.toMatchObject({
      status: 403,
      message: "approval: the passkey was confirmed for something other than this; look at it again, then confirm with your passkey again (challenge-wrong-action); nothing changed",
    });
    // an odd reason is not repeated, and a data plane out of reach is a 502
    const odd = recordingPlane({ approve: new DataPlaneError(400, "odd", "a reason with spaces") });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(odd.plane))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("(refused)") });
    const away = recordingPlane({ approve: new Error("connect ECONNREFUSED") });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(away.plane))).rejects.toMatchObject({ status: 502 });
    expect(db.live).toEqual([]);
    expect(db.environments).toEqual([]);
    expect(db.requests[0]!.status).toBe("pending");
  });

  it("drops what was signed at a rejection, also with no git token: the row and its audit entry go in one transaction", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await rejectRequest(db.store, "admin", request.id, "no", dp.plane);
    expect(dp.calls).toEqual([{ op: "dropPending", input: { actor: actor("admin"), passkey: PASSKEY, environment: "acme-web", requestId: request.id } }]);
    expect(db.requests).toEqual([]);
    expect(db.audits.map((entry) => entry.eventType)).toEqual(["SANDBOX_ENVIRONMENT_REJECTED"]);
  });

  it("does not ask the data plane when the name was taken meanwhile", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.live.push({ orgId: ORG, key: "acme-web", config: {}, enabled: true, workspaceId: "ws_other", createdByUserId: "x", updatedByUserId: "x", approvedRequestId: "req-x" } as never);
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toThrow();
    expect(dp.calls).toEqual([]);
  });
});

describe("a request takes no keys in the clear", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });

  it("refuses a credentials field in the settings, and saves nothing", async () => {
    const withKeys = { ...testSettings(), credentials: [{ name: "llm", host: "llm.example.com", header: "Authorization" }] };
    await expect(submitRequest(db.store, PLATFORM, "asker", withKeys)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("credentials") });
    await expect(submitRequest(db.store, PLATFORM, "asker", { ...testSettings(), credentials: [] })).rejects.toMatchObject({ status: 400 });
    expect(db.requests).toEqual([]);
  });

  it("takes a body of { fields } and git org tokens in their boxes only: anything else is refused by name and never repeated", () => {
    const refused = (body: unknown) => {
      try {
        requestBody(body);
        return null;
      } catch (err) {
        return err as Error & { status?: number };
      }
    };
    for (const body of [
      { fields: testSettings(), credentialKeys: { llm: { sealed: "test-only-box" } } },
      { fields: testSettings(), credentialValues: { llm: "test-only-plain" } },
      { fields: testSettings(), value: "test-only-plain" },
      { fields: testSettings(), extra: 1 },
    ]) {
      const error = refused(body);
      expect(error?.status).toBe(400);
      expect(error!.message).toContain("the only keys it takes are git org tokens, encrypted in the browser");
      expect(error!.message).not.toContain("test-only-plain");
      expect(error!.message).not.toContain("test-only-box");
    }
    // what is asked for, signed: the request's id, its hash and the device's signature
    const requestId = "0b9f3a52-1111-4222-8333-444455556666";
    const ask = { hash: "0".repeat(64), deviceSignature: "TEST-ONLY-signature" };
    expect(refused({ fields: testSettings(), requestId, ask, credentialKeys: {} })!.message).toMatch(/^credentialKeys: not part of a request/);
    expect(requestBody({ fields: { a: 1 }, requestId, ask })).toEqual({ fields: { a: 1 }, requestId, ask, orgTokens: [] });
    for (const body of [undefined, { fields: {} }, { fields: {}, requestId }, { fields: {}, ask }, { fields: {}, requestId, ask: { hash: ask.hash } }, { fields: {}, requestId, ask: { ...ask, hash: "x" } }, { fields: {}, requestId, ask: { ...ask, deviceSignature: "" } }, { fields: {}, requestId, ask: { ...ask, by: "admin" } }, { fields: {}, requestId: "req-1", ask }]) expect(refused(body)?.status, JSON.stringify(body)).toBe(400);
    // a token: its box and the device's signature, for one org and the same request id
    const token = { org: "github.com/acme", ...BOX };
    expect(requestBody({ fields: {}, requestId, ask, orgTokens: [token] })).toEqual({ fields: {}, requestId, ask, orgTokens: [token] });
    for (const body of [
      { fields: {}, requestId, orgTokens: [{ ...token, value: "test-only-plain" }] },
      { fields: {}, requestId, orgTokens: [{ ...token, box: "test-only-plain" }] },
      { fields: {}, requestId, orgTokens: [{ ...token, box: `${BOX.box}=` }] },
      // the box of before: sealed to the data plane, which could read it
      { fields: {}, requestId, orgTokens: [{ org: token.org, box: { keyId: "k1", epk: "e", sealed: "test-only-plain", deviceSignature: "s" } }] },
      { fields: {}, requestId, orgTokens: [{ org: token.org, box: BOX.box }] },
      { fields: {}, requestId, orgTokens: [{ org: "github.com/acme", token: "test-only-plain" }] },
      { fields: {}, requestId, orgTokens: [{ ...token, org: "github.com/~someone" }] },
    ].map((body) => ({ ...body, ask }))) {
      const error = refused(body);
      expect([JSON.stringify(body), error?.status]).toEqual([JSON.stringify(body), 400]);
      expect(error!.message).not.toContain("test-only-plain");
    }
    expect(replacementBody({ ...token, requestId })).toEqual({ ...token, requestId });
    expect(() => replacementBody({ ...token, requestId, value: "test-only-plain" })).toThrow("value: not part of a request");
    expect(() => replacementBody({ ...token, requestId, box: "test-only-plain" })).toThrow(/^box: must be a box made for the git gateway$/);
  });

  it("still refuses a secret typed into a plain field: a variable, the build commands, a boot step", async () => {
    // TEST ONLY: shaped like a GitHub token, made up here
    const token = `ghp_TESTONLY${"0".repeat(24)}`;
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ env: [{ name: "APP_MODE", value: token }] }))).rejects.toThrow("looks like a secret");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ env: [{ name: "SERVICE_API_KEY", value: "plain" }] }))).rejects.toThrow("looks like a secret");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ extraBuildCommands: `curl -H "Authorization: Bearer ${token}" https://packages.example.com` }))).rejects.toThrow("looks like it holds a secret");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ steps: [{ type: "run", label: "migrate", cmd: `TOKEN=${token} npm run migrate` }] }))).rejects.toThrow("looks like it holds a secret");
    expect(db.requests).toEqual([]);
  });
});

describe("git org tokens", () => {
  const ID = "0b9f3a52-1111-4222-8333-444455556666";
  const OTHER_ID = "0b9f3a52-1111-4222-8333-444455557777";
  let db: ReturnType<typeof memoryStore>;
  let dp: ReturnType<typeof recordingPlane>;
  const sent = (orgs: string[], requestId = ID) => ({ requestId, tokens: orgs.map((org) => ({ ...BOX, org, box: testOrgTokenBox(org) })) });
  const submit = (orgs: string[], requestId = ID, settings = testSettings()) => submitRequest(db.store, PLATFORM, "asker", settings, sent(orgs, requestId), db.vault(dp.plane));

  beforeEach(() => {
    db = memoryStore();
    dp = recordingPlane();
    db.state.orgs = new Set(["git.example.net/acme"]);
  });

  it("needs a token for every org that has none: without it, or with one too many, nothing is kept and nothing is saved", async () => {
    await expect(submit([])).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^github\.com\/acme-org: your organization has no git token for this org yet/) });
    await expect(submit(["git.example.net/acme"])).rejects.toThrow("git.example.net/acme: no token is needed for this org");
    await expect(submit(["github.com/acme-org", "github.com/other-org"])).rejects.toThrow("github.com/other-org: no token is needed for this org");
    await expect(submit(["github.com/acme-org", "github.com/acme-org"])).rejects.toThrow("an org is listed twice");
    db.state.orgs = new Set();
    await expect(submit(["github.com/acme-org"])).rejects.toThrow("git.example.net/acme: your organization has no git token for this org yet");
    // the list can't be read: never taken for "no org has one", nor for "every org has one"
    db.state.orgs = null;
    await expect(submit([])).rejects.toMatchObject({ status: 502 });
    await expect(submit(["github.com/acme-org"])).rejects.toMatchObject({ status: 502 });
    expect([dp.calls, db.requests]).toEqual([[], []]);
  });

  it("needs none for an org set up on the gateway by hand", async () => {
    const settings = testSettings({ repos: [{ url: "https://github.com/by-hand-org/tool.git", branch: "main", access: "r" }] });
    expect((await submit([], ID, settings)).orgTokens).toEqual({});
    await expect(submit(["github.com/by-hand-org"], OTHER_ID, { ...settings, name: "acme-api" })).rejects.toThrow("no token is needed");
  });

  it("saves the request with each org's name and its box's hash only, then hands what was signed and every box to the data plane in one call, for exactly this person, environment and request", async () => {
    db.state.orgs = new Set();
    const request = await submit([...ORGS].reverse());
    expect(request).toMatchObject({ id: ID, kind: "environment", name: "acme-web", status: "pending", orgTokens: hashesOf(ORGS) });
    const ask = await askOf(ID, testSettings(), hashesOf(ORGS));
    expect(dp.calls).toEqual([
      { op: "keepAsk", input: { actor: actor("asker"), environment: "acme-web", requestId: ID, ...ask, tokens: [...ORGS].reverse().map((org) => ({ ...BOX, org, box: testOrgTokenBox(org) })) } },
    ]);
    expect(db.requests[0]!.fields).toEqual({ ...testSettings(), orgTokens: hashesOf(ORGS) });
    for (const org of ORGS) expect(JSON.stringify([db.requests, request])).not.toContain(testOrgTokenBox(org));
  });

  it("with no org set up by hand, a request for a github.com/juspay repository must bring that org's token, like any other", async () => {
    // the list as both public files ship it (platform.test.ts)
    const platform = parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: { ...TEST_PLATFORM_FILE.cluster, gatewayOrgsSetUpByHand: [] } });
    expect(platform.clusterProblems).toEqual([]);
    db.state.orgs = new Set();
    db.state.visibility.set("github.com/juspay/hyperswitch", "public");
    const settings = testSettings({ repos: [{ url: "https://github.com/juspay/hyperswitch.git", branch: "main", access: "r" }] });
    const choices = await orgChoices(db.store, platform, ["https://github.com/juspay/hyperswitch.git"]);
    expect(choices.orgs).toEqual([{ org: "github.com/juspay", state: "missing" }]);
    await expect(submitRequest(db.store, platform, "asker", settings, null, dp.plane)).rejects.toThrow("github.com/juspay");
    expect([dp.calls, db.requests]).toEqual([[], []]);
    const request = await submitRequest(db.store, platform, "asker", settings, sent(["github.com/juspay"]), dp.plane);
    expect(request).toMatchObject({ status: "pending", orgTokens: hashesOf(["github.com/juspay"]) });
    const { approval } = await prepare(db.store, platform, "admin", request.id);
    expect(approval.settings.orgTokens).toEqual(hashesOf(["github.com/juspay"]));
  });

  it("takes no orgTokens from the form, and no token before the platform's cluster values are filled in", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", { ...testSettings(), orgTokens: hashesOf(["github.com/acme-org"]) }, null, dp.plane)).rejects.toThrow("orgTokens");
    await expect(submitRequest(db.store, NO_CLUSTER, "asker", testSettings(), sent(["github.com/acme-org"]), dp.plane)).rejects.toThrow("cannot be taken until the platform's cluster values");
    expect([dp.calls, db.requests]).toEqual([[], []]);
  });

  it("never puts a token in another request's place: an id in use is refused before anything is sent", async () => {
    await submit(["github.com/acme-org"]);
    const calls = dp.calls.length;
    await expect(submit(["github.com/acme-org"], ID, testSettings({ name: "acme-api" }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already sent") });
    expect([dp.calls.length, db.requests.length]).toEqual([calls, 1]);
  });

  it("saves the row before the data plane is asked, and deletes it again when the data plane does not keep what came with it", async () => {
    /** A data plane that answers `error`, and says whether the row was saved when it was asked. */
    const failing = (error: Error) => {
      const seen: boolean[] = [];
      const plane: ApprovalPlane = {
        ...dp.plane,
        keepAsk: async () => {
          seen.push(db.requests.some((row) => row.id === ID));
          throw error;
        },
      };
      return { plane, seen };
    };
    const refusing = failing(new DataPlaneError(409, "data plane 409", "org-token-exists: the org already has a token"));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings(), sent(["github.com/acme-org"]), refusing.plane)).rejects.toMatchObject({ status: 409, code: "org-token-exists", message: expect.stringContaining("another request already added") });
    const away = failing(new Error("connect ECONNREFUSED"));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings(), sent(["github.com/acme-org"]), away.plane)).rejects.toMatchObject({ status: 502 });
    expect([refusing.seen, away.seen, db.requests]).toEqual([[true], [true], []]);
    // the same id again, now that nothing is kept for it on either side
    expect(await submit(["github.com/acme-org"])).toMatchObject({ id: ID, status: "pending" });
  });

  it("sends nothing to the data plane when the row can't be saved", async () => {
    db.state.failCreate = true;
    await expect(submit(["github.com/acme-org"])).rejects.toThrow("could not be saved");
    expect([dp.calls, db.requests]).toEqual([[], []]);
  });

  it("answers the data plane's refusal when the row can't be deleted either: the row waits, nothing is kept for it, and an admin's reject removes it", async () => {
    const refusing = recordingPlane({ keepAsk: new DataPlaneError(403, "data plane 403", "signature-wrong-key") });
    errorsLogged.length = 0;
    db.state.failDiscard = true;
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings(), sent(["github.com/acme-org"]), refusing.plane)).rejects.toMatchObject({ status: 403, code: "signature-wrong-key" });
    expect(db.requests.map((row) => [row.id, row.status])).toEqual([[ID, "pending"]]);
    expect(errorsLogged).toEqual([
      expect.stringMatching(/^sandbox-environment-requests: \[request\] request \S+: the data plane did not keep it, and its row could not be deleted: it waits with nothing kept for it at the data plane, so it can't be approved; an admin's reject removes it\. TEST-ONLY: the row could not be deleted$/),
    ]);
    await rejectRequest(db.store, "admin", ID, "it was never kept", dp.plane);
    expect([db.requests, db.audits.map((entry) => entry.eventType), dp.calls.map((call) => call.op)]).toEqual([[], ["SANDBOX_ENVIRONMENT_REJECTED"], ["dropPending"]]);
  });

  it("sends nothing when what was signed is not what would be saved", async () => {
    const settings = testSettings();
    const tokens = sent(["github.com/acme-org"]).tokens;
    const signed = await askOf(ID, settings, sentHashes(tokens));
    const asks = {
      "another form": await askOf(ID, testSettings({ extraBuildCommands: "curl x" }), sentHashes(tokens)),
      "another request": await askOf(OTHER_ID, settings, sentHashes(tokens)),
      "another token": await askOf(ID, settings, hashesOf(["git.example.net/acme"])),
      "no token": await askOf(ID, settings),
    };
    for (const [what, ask] of Object.entries(asks)) {
      const said = submitSigned(db.store, PLATFORM, "asker", settings, { actor: actor("asker"), requestId: ID, ask, tokens }, dp.plane);
      await expect(said, what).rejects.toMatchObject({ status: 400, code: "ask-changed", message: expect.stringContaining("not what would be saved") });
    }
    // saved as typed but for the spaces the form leaves out: that is another text too
    await expect(submitSigned(db.store, PLATFORM, "asker", { ...settings, displayName: ` ${settings.displayName}` }, { actor: actor("asker"), requestId: ID, ask: signed, tokens }, dp.plane)).resolves.toMatchObject({ status: "pending" });
    expect(dp.calls.map((call) => call.op)).toEqual(["keepAsk"]);
  });

  it("drops what the data plane keeps for the request at a rejection, and keeps the request when the data plane can't", async () => {
    await submit(["github.com/acme-org"]);
    const away = recordingPlane({ dropPending: new Error("connect ECONNREFUSED") });
    await expect(rejectRequest(db.store, "admin", ID, "no", away.plane)).rejects.toMatchObject({ status: 502 });
    expect([db.requests.length, db.audits]).toEqual([1, []]);
    await rejectRequest(db.store, "admin", ID, "no", dp.plane);
    expect(dp.calls.at(-1)).toEqual({ op: "dropPending", input: { actor: actor("admin"), passkey: PASSKEY, environment: "acme-web", requestId: ID } });
    expect([db.requests.length, db.audits.length]).toEqual([0, 1]);
  });

  it("names each org and its token's box in the approval, so the passkey covers them; the files and the profile do not change", async () => {
    await submit(["github.com/acme-org"]);
    const { approval } = await prepare(db.store, PLATFORM, "admin", ID);
    expect(approval.settings.orgTokens).toEqual(hashesOf(["github.com/acme-org"]));
    expect(approveTarget({ ...approval, settings: { ...approval.settings, orgTokens: { "github.com/acme-org": "0".repeat(64) } } })).not.toBe(approveTarget(approval));
    const { orgTokens: _orgs, ...without } = approval.settings;
    expect(approveTarget({ ...approval, settings: without })).not.toBe(approveTarget(approval));
    // nothing about a token is in what is generated or in the profile a run reads
    const { config, record } = splitApprovedConfig(approval.config);
    expect(JSON.stringify([config, approval.files])).not.toContain("orgTokens");
    expect(record!.fields).toEqual({ ...testSettings(), orgTokens: hashesOf(["github.com/acme-org"]) });
    const approved = await approveRequest(db.store, PLATFORM, { actor: actor("admin"), passkey: PASSKEY }, ID, db.vault(dp.plane));
    // an approved one still names them: the gateway needs each of these tokens set up
    expect(approved).toMatchObject({ status: "approved", orgTokens: hashesOf(["github.com/acme-org"]) });
  });

  it("a saved request whose tokens are not orgs with their boxes' hashes is refused by name, not read as one without tokens", async () => {
    await submit(["github.com/acme-org"]);
    for (const orgTokens of [["github.com/acme-org"], { "github.com/acme-org": "x" }, { "github.com/acme-org": testOrgTokenBox("x") }, { acme: "0".repeat(64) }, {}, "x"]) {
      db.requests[0]!.fields = { ...testSettings(), orgTokens } as unknown as RequestRow["fields"];
      await expect(prepare(db.store, PLATFORM, "admin", ID), JSON.stringify(orgTokens)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("orgTokens") });
    }
  });

  it("refuses an approval when another request added the org's token first, and says which org and what to do", async () => {
    await submit(["github.com/acme-org"]);
    db.state.orgs!.add("github.com/acme-org");
    const reason = "github.com/acme-org: another request of your organization already added this org's git token";
    const detail = await requestDetail(db.store, PLATFORM, ID, "admin");
    expect(detail.orgs).toEqual([
      { org: "git.example.net/acme", state: "has-token" },
      { org: "github.com/acme-org", state: "taken" },
    ]);
    expect(detail.preview).toEqual({ ok: false, problems: [expect.stringContaining(reason)] });
    // the approval's first step reads no list; the approval reads it, and refuses before anything is written
    expect(await prepare(db.store, PLATFORM, "admin", ID)).toMatchObject({ approval: { settings: { requestId: ID } } });
    await expect(approveRequest(db.store, PLATFORM, { actor: actor("admin"), passkey: PASSKEY }, ID, db.vault(dp.plane))).rejects.toMatchObject({ status: 409, message: expect.stringContaining(reason) });
    expect([db.environments, db.requests.length]).toEqual([[], 1]);
    // at the same moment: claw-auth's list does not have it yet, the vault refuses
    db.state.orgs!.delete("github.com/acme-org");
    const late = recordingPlane({ approve: new DataPlaneError(409, "data plane 409", "org-token-exists: settings.orgTokens[0] already has a token; replace it instead") });
    await expect(approve(db.store, PLATFORM, "admin", ID, db.vault(late.plane))).rejects.toMatchObject({ status: 409, code: "org-token-exists", message: expect.stringContaining("another request already added the git token of an org in this one") });
    expect([db.environments, db.requests.length]).toEqual([[], 1]);
  });

  it("shows the approver each org's state; a list that can't be read is said so, and the approval is refused then", async () => {
    await submit(["github.com/acme-org"]);
    expect(await requestDetail(db.store, PLATFORM, ID, "admin")).toMatchObject({
      orgs: [
        { org: "git.example.net/acme", state: "has-token" },
        { org: "github.com/acme-org", state: "new-token" },
      ],
      orgTokensUnread: false,
    });
    db.state.orgs = new Set();
    const missing = await requestDetail(db.store, PLATFORM, ID, "admin");
    expect(missing.orgs![0]).toEqual({ org: "git.example.net/acme", state: "missing" });
    expect(missing.preview).toEqual({ ok: false, problems: [expect.stringContaining("git.example.net/acme: your organization has no git token for this org")] });
    // the admin confirmed with their passkey and the list can't be read: they are told, never shown "unknown" as if it were read
    db.state.orgs = null;
    await expect(requestDetail(db.store, PLATFORM, ID, "admin")).rejects.toMatchObject({ status: 502 });
    await expect(approve(db.store, PLATFORM, "admin", ID, db.vault(dp.plane))).rejects.toMatchObject({ status: 502 });
  });

  it("reads the org's git token list only with the admin's passkey for it: without one nothing is kept, saved or approved, and the detail reads none", async () => {
    const urls = testSettings().repos.map((repo) => repo.url);
    db.state.readsOrgTokens = false;
    const needed = { status: 403, code: "admin-passkey-required", message: expect.stringContaining("Confirm with your passkey to see which git orgs already have a token") };
    await expect(submit(["github.com/acme-org"])).rejects.toMatchObject(needed);
    await expect(orgChoices(db.store, PLATFORM, urls)).rejects.toMatchObject(needed);
    // an empty list of addresses needs no list: only a new id, and the Claw org a token is encrypted for
    expect(await orgChoices(db.store, PLATFORM, [])).toMatchObject({ clawOrg: ORG, orgs: [], refused: [] });
    expect([dp.calls, db.requests, db.state.listReads]).toEqual([[], [], 0]);

    db.state.readsOrgTokens = true;
    await submit(["github.com/acme-org"]);
    expect(db.state.listReads).toBe(1);
    db.state.readsOrgTokens = false;
    const detail = await requestDetail(db.store, PLATFORM, ID, "admin");
    expect(detail).toMatchObject({ orgTokensUnread: true, orgs: [{ org: "git.example.net/acme", state: "unknown" }, { org: "github.com/acme-org", state: "unknown" }] });
    // the approval's first step reads no list: the approval reads it, and checks every org again then
    expect(await prepare(db.store, PLATFORM, "admin", ID)).toMatchObject({ approval: { settings: { requestId: ID } } });
    expect(db.state.listReads).toBe(1);
    await expect(approve(db.store, PLATFORM, "admin", ID, db.vault(dp.plane))).rejects.toMatchObject(needed);
    expect([db.environments, db.requests.length, db.state.listReads]).toEqual([[], 1, 1]);
    // a rejection needs no list
    expect((await rejectRequest(db.store, "admin", ID, null, dp.plane)).status).toBe("rejected");
    expect([db.requests, db.state.listReads]).toEqual([[], 1]);
  });

  it("tells the form which orgs its addresses belong to, with a fresh id each time; addresses that are none are left out", async () => {
    const repos = ["https://github.com/acme-org/shared-lib.git", "git@github.com:acme-org/other.git", "ssh://git@ssh.git.example.net/acme/web.git", "https://git.example.net/scm/ACME/api.git", "https://git.example.net/scm/~someone/own.git", "https://github.com/by-hand-org/tool", "not an address", ""];
    const first = await orgChoices(db.store, PLATFORM, repos);
    expect(first.orgs).toEqual([
      { org: "git.example.net/acme", state: "has-token" },
      { org: "github.com/acme-org", state: "missing" },
      { org: "github.com/by-hand-org", state: "has-token" },
    ]);
    expect(first.requestId).not.toBe((await orgChoices(db.store, PLATFORM, repos)).requestId);
    expect(first.refused).toEqual([]);
    // a new environment's builder clones the public GitHub one; the form says what happens to each other one
    const unknown = offDiskWarning({ reason: "unknown", host: "github.com" });
    const elsewhere = offDiskWarning({ reason: "not-github", host: "git.example.net" });
    expect(first.offDisk).toEqual([
      { url: "git@github.com:acme-org/other.git", warning: unknown },
      { url: "ssh://git@ssh.git.example.net/acme/web.git", warning: elsewhere },
      { url: "https://git.example.net/scm/ACME/api.git", warning: elsewhere },
      { url: "https://git.example.net/scm/~someone/own.git", warning: elsewhere },
      { url: "https://github.com/by-hand-org/tool", warning: unknown },
    ]);
    // the git host is named, and what the git gateway does with a list that mixes public and private repositories is said
    expect(elsewhere).toBe(
      "not put on the disk (it is on git.example.net, not on GitHub). Each sandbox clones it when it starts, through the git gateway; no packages are installed for it in advance. When the list of repositories mixes public and private ones, the git gateway gives its sandboxes no git at all, so keep all of them public or all of them private.",
    );
    // repositories added to a profile are never on a disk: GitHub is not asked
    db.state.askedGitHub = [];
    expect((await orgChoices(db.store, PLATFORM, repos, true)).offDisk).toEqual([]);
    expect(db.state.askedGitHub).toEqual([]);
    expect((await orgChoices(db.store, NO_CLUSTER, repos)).orgs.map((entry) => entry.state)).toEqual(["unknown", "unknown", "unknown"]);
    db.state.orgs = null;
    await expect(orgChoices(db.store, PLATFORM, repos)).rejects.toMatchObject({ status: 502 });
  });

  it("tells the form which addresses are on a git host the gateway does not serve, and asks no token for their org; sending them is refused", async () => {
    const githubOnly = parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: { ...TEST_PLATFORM_FILE.cluster, gatewayGitHosts: ["github.com"] } });
    expect(githubOnly.clusterProblems).toEqual([]);
    db.state.orgs = new Set();
    const bitbucket = ["ssh://git@ssh.git.example.net/acme/web.git", "https://git.example.net/scm/acme/api.git"];
    const problem = "the git gateway doesn't serve git.example.net, so no sandbox could clone it";
    const choices = await orgChoices(db.store, githubOnly, [...bitbucket, "https://github.com/acme-org/shared-lib.git", "not an address"]);
    expect(choices).toMatchObject({ orgs: [{ org: "github.com/acme-org", state: "missing" }], refused: bitbucket.map((url) => ({ url, problem })) });
    await expect(submitRequest(db.store, githubOnly, "asker", testSettings())).rejects.toMatchObject({ status: 400, message: `repos.0.url: ${problem}` });
    expect(db.requests).toEqual([]);
    // an address that names no git org (a personal space) is refused as it is typed: no list is read, so no passkey is needed
    db.state.readsOrgTokens = false;
    const listReads = db.state.listReads;
    const personal = "https://git.example.net/scm/~someone/own.git";
    expect(await orgChoices(db.store, githubOnly, [personal])).toMatchObject({ orgs: [], refused: [{ url: personal, problem }] });
    expect(db.state.listReads).toBe(listReads);
  });

  it("refuses a repository of a Bitbucket personal space: it has no project, so no token can be made for it", async () => {
    const settings = testSettings({ repos: [{ url: "ssh://git@ssh.git.example.net/~someone/web.git", branch: "main", access: "r" }] });
    await expect(submit([], ID, settings)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("a personal space has no Bitbucket project") });
  });

  describe("a new token for an org that has one", () => {
    const ORG = "git.example.net/acme";
    const replace = (user = "asker", org = ORG, requestId = ID) => submitReplacement(db.store, PLATFORM, user, { ...BOX, actor: actor(user), org, requestId }, db.vault(dp.plane));
    const approveNew = (user: string) => approveRequest(db.store, PLATFORM, { actor: actor(user), passkey: PASSKEY }, ID, db.vault(dp.plane));

    it("waits as a request of its own, approved by another org admin with a passkey for that request and org", async () => {
      const request = await replace();
      expect(request).toMatchObject({ id: ID, kind: "org-token", name: ORG, orgTokens: { [ORG]: createHash("sha256").update(BOX.box, "utf8").digest("hex") }, status: "pending", requestedByYou: true });
      expect(dp.calls).toEqual([{ op: "keepToken", input: { actor: actor("asker"), environment: null, requestId: ID, org: ORG, ...BOX } }]);
      expect(JSON.stringify([db.requests, request])).not.toContain(BOX.box);
      expect(await requestDetail(db.store, PLATFORM, ID, "admin")).toMatchObject({ kind: "org-token", preview: null, orgs: null });
      await expect(approveNew("asker")).rejects.toMatchObject({ status: 403, code: "self-approval" });
      await expect(prepare(db.store, PLATFORM, "admin", ID)).rejects.toThrow("nothing to prepare");
      expect(dp.calls).toHaveLength(1);
      const approved = await approveNew("admin");
      expect(approved).toMatchObject({ kind: "org-token", name: ORG, status: "approved", reviewedBy: { id: "admin" } });
      expect(dp.calls.at(-1)).toEqual({ op: "replaceToken", input: { actor: actor("admin"), passkey: PASSKEY, requestId: ID, org: ORG } });
      expect([db.requests, db.environments]).toEqual([[], []]);
      expect(db.audits).toEqual([expect.objectContaining({ eventType: "SANDBOX_ORG_TOKEN_REPLACED", actorUserId: "admin", metadata: { kind: "sandboxOrgToken", requestId: ID, org: ORG, requestedByUserId: "asker" } })]);
    });

    it("is only for an org whose token the vault holds, one at a time", async () => {
      await expect(replace("asker", "github.com/acme-org")).rejects.toMatchObject({ status: 404, message: expect.stringContaining("has no git token to replace") });
      await expect(replace("asker", "github.com/by-hand-org")).rejects.toMatchObject({ status: 400, message: expect.stringContaining("by hand") });
      expect(dp.calls).toEqual([]);
      await replace();
      await expect(replace("other", ORG, "0b9f3a52-1111-4222-8333-444455557777")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already waiting for review") });
      expect([dp.calls.length, db.requests.length]).toEqual([1, 1]);
    });

    it("stays waiting when the data plane refuses the passkey; a rejection drops the new token and leaves the old one", async () => {
      await replace();
      const refusing = recordingPlane({ replaceToken: new DataPlaneError(403, "data plane 403", "challenge-wrong-action") });
      await expect(approveRequest(db.store, PLATFORM, { actor: actor("admin"), passkey: PASSKEY }, ID, refusing.plane)).rejects.toMatchObject({ status: 403, code: "challenge-wrong-action" });
      expect([db.requests.length, db.audits]).toEqual([1, []]);
      await rejectRequest(db.store, "asker", ID, null, dp.plane);
      expect(dp.calls.at(-1)).toEqual({ op: "dropPending", input: { actor: actor("asker"), passkey: PASSKEY, environment: null, requestId: ID } });
      expect([db.requests, db.state.orgs!.has(ORG)]).toEqual([[], true]);
    });

    it("the list names each org, its version, who asked and approved, a waiting new one, and those set up by hand; never a token", async () => {
      await replace();
      const at = new Date("2026-12-17T00:00:00Z");
      const tokens: SandboxOrgToken[] = [
        { org: "github.com/zeta", version: 1, requestedBy: "asker", approvedBy: "ghost", approvedAt: at },
        { org: ORG, version: 3, requestedBy: "asker", approvedBy: "admin", approvedAt: at },
      ];
      let reads = 0;
      const list = async () => {
        reads += 1;
        return tokens;
      };
      expect(await orgTokenList({ ...db.store, orgTokens: list }, PLATFORM)).toEqual({
        clawOrg: actor("x").org,
        orgs: [
          { org: ORG, version: 3, requestedBy: { id: "asker", name: "Name of asker", email: "asker@example.com" }, approvedBy: { id: "admin", name: "Name of admin", email: "admin@example.com" }, approvedAt: at, replacementWaiting: true },
          { org: "github.com/zeta", version: 1, requestedBy: { id: "asker", name: "Name of asker", email: "asker@example.com" }, approvedBy: { id: "ghost", name: null, email: null }, approvedAt: at, replacementWaiting: false },
        ],
        setUpByHand: ["github.com/by-hand-org"],
      });
      // read once, through the store, which reads it for its signed-in admin with their passkey for it
      expect(reads).toBe(1);
      db.state.orgs = null;
      await expect(orgTokenList(db.store, PLATFORM)).rejects.toMatchObject({ status: 502 });
      db.state.readsOrgTokens = false;
      await expect(orgTokenList(db.store, PLATFORM)).rejects.toMatchObject({ status: 403, code: "admin-passkey-required" });
    });
  });
});

describe("what the approval screen points out", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
    PLANE = recordingPlane().plane;
  });

  it("marks what nothing approved has as new, counts the requester's other requests, and names the workspace", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const other = await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-api" }));
    // as if this org had a token for neither git org: the first time either is used, the admin is asked to look
    db.state.orgs = new Set();
    expect((await requestDetail(db.store, PLATFORM, first.id, "admin")).warnings!.isNew).toEqual({ orgs: ORGS, image: true });
    db.state.orgs = new Set(ORGS);
    const before = (await requestDetail(db.store, PLATFORM, first.id, "admin")).warnings;
    expect(before).toEqual({
      isNew: { orgs: [], image: true },
      requester: { place: { member: true, role: "ADMIN" }, otherPending: 1, approvedBefore: 0 },
      workspace: { name: "Acme" },
    });
    // the other one approved: the same orgs and image are in use now
    await approve(db.store, PLATFORM, "admin", other.id, db.vault(PLANE));
    expect((await requestDetail(db.store, PLATFORM, first.id, "admin")).warnings).toMatchObject({ isNew: { orgs: [], image: false }, requester: { otherPending: 0, approvedBefore: 1 } });
    // an approved one has none
    expect((await requestDetail(db.store, PLATFORM, other.id, "admin")).warnings).toBeNull();
  });

  it("still shows the request when the vault's list can't be read: it says it could not compare, never that nothing is new; the files, which need no list, are shown, and the approval is refused", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings({ workspaceId: "ws_2" }));
    db.state.unread = true;
    // loaded without the passkey for the org's git tokens, as the screen first loads it
    db.state.readsOrgTokens = false;
    const detail = await requestDetail(db.store, PLATFORM, request.id, "admin");
    expect(detail.warnings).toMatchObject({ isNew: null, requester: { place: null, otherPending: 0, approvedBefore: null }, workspace: null });
    expect(detail).toMatchObject({ fields: testSettings({ workspaceId: "ws_2" }), orgs: [{ state: "unknown" }, { state: "unknown" }] });
    expect(detail.preview).toMatchObject({ ok: true });
    // an approval reads the vault, and does not go on without it
    db.state.readsOrgTokens = true;
    await expect(prepare(db.store, PLATFORM, "admin", request.id)).rejects.toMatchObject({ status: 502 });
    db.state.unread = false;
    expect((await requestDetail(db.store, PLATFORM, request.id, "admin")).preview).toMatchObject({ ok: true });
  });

  it("changes nothing of what is shown, approved or saved: the files, the fingerprint and the approval are the same", async () => {
    const plain = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const warned = await requestDetail(db.store, PLATFORM, plain.id, "admin");
    const sources = { approvedInUse: vi.fn(), otherPending: vi.fn(), workspacePlace: vi.fn() };
    for (const source of Object.values(sources)) source.mockRejectedValue(new Error("TEST-ONLY: can't be read"));
    const unread = await requestDetail({ ...db.store, ...sources }, PLATFORM, plain.id, "admin");
    expect(unread.warnings).toMatchObject({ isNew: null, requester: { place: null, otherPending: null, approvedBefore: null }, workspace: null });
    const files = (detail: typeof warned) => (detail.preview?.ok ? [detail.preview.fingerprint, detail.preview.files.map((file) => file.path)] : null);
    expect(files(unread)).toEqual(files(warned));
    for (const source of Object.values(sources)) source.mockClear();
    const { approval } = await prepare({ ...db.store, ...sources }, PLATFORM, "admin", plain.id);
    expect(JSON.stringify(approval)).not.toContain("check this line");
    const done = await approveRequest({ ...db.store, ...sources }, PLATFORM, { actor: actor("admin"), passkey: PASSKEY }, plain.id, db.vault(PLANE));
    expect(done.status).toBe("approved");
    // an approval asks for none of it
    expect(Object.values(sources).map((source) => source.mock.calls.length)).toEqual([0, 0, 0]);
  });
});

describe("two Claw orgs on one queue, one vault and one cluster", () => {
  const OTHER = "org-other";
  let db: ReturnType<typeof memoryStore>;
  let theirs: RequestStore;
  beforeEach(() => {
    db = memoryStore();
    theirs = db.storeOf(OTHER);
    PLANE = recordingPlane().plane;
  });
  const missing = { status: 404 };
  it("an org gets an environment built from a public repository as any other does: no builder key, and the files say whose it is", async () => {
    const repos = [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" as const }];
    const text = async (store: RequestStore, user: string, settings: ReturnType<typeof testSettings>): Promise<string> => {
      const tokens = store === theirs ? { requestId: randomUUID(), tokens: [{ org: "github.com/acme-org", ...BOX }] } : null;
      const { id } = await submitRequest(store, PLATFORM, user, settings, tokens, PLANE);
      const { preview } = await requestDetail(store, PLATFORM, id, "admin");
      if (!preview?.ok) throw new Error(`TEST-ONLY: no files: ${JSON.stringify(preview)}`);
      return preview.files.map((file) => file.content).join("\n");
    };
    expect(await orgChoices(theirs, PLATFORM, [repos[0]!.url])).toMatchObject({ refused: [], offDisk: [] });
    const ours = await text(db.store, "asker", testSettings({ repos }));
    const other = await text(theirs, "their-asker", testSettings({ name: "their-web", workspaceId: "ws_other_org", repos }));
    for (const files of [ours, other]) expect(files).not.toMatch(/secretName|secret:/);
    expect([ours.includes(OTHER), other.includes(`Claw org \`${ORG}\``)]).toEqual([false, false]);
    expect(ours).toContain(`Claw org \`${ORG}\``);
    expect(other).toContain(`Claw org \`${OTHER}\``);
  });

  it("another org's admin doesn't find, list, approve, reject or download a request, and it stays as it was", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const dp = recordingPlane();
    const tries = (id: string): Record<string, () => Promise<unknown>> => ({
      detail: () => requestDetail(theirs, PLATFORM, id, "their-admin"),
      prepare: () => prepare(theirs, PLATFORM, "their-admin", id),
      approve: () => approve(theirs, PLATFORM, "their-admin", id, db.vault(dp.plane)),
      reject: () => rejectRequest(theirs, "their-admin", id, null, dp.plane),
      download: () => downloadFiles(theirs, { actor: actor("their-admin", OTHER), passkey: PASSKEY }, id),
    });
    const before = JSON.stringify(db.requests);
    for (const [what, attempt] of Object.entries(tries(request.id))) await expect(attempt(), what).rejects.toMatchObject(missing);
    expect([await listRequests(theirs, "their-admin"), JSON.stringify(db.requests), dp.calls, db.audits]).toEqual([[], before, [], []]);
    // nor once it is approved
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE));
    for (const [what, attempt] of Object.entries(tries(request.id))) await expect(attempt(), `approved: ${what}`).rejects.toMatchObject(missing);
    expect([await listRequests(theirs, "their-admin"), dp.calls]).toEqual([[], []]);
  });

  it("a request is for a workspace of its own org only: another org's, or one nobody knows, is refused alike, also when it is approved", async () => {
    const said = async (workspaceId: string): Promise<string> => submitRequest(db.store, PLATFORM, "asker", testSettings({ workspaceId })).then(() => "taken", (err: Error) => err.message);
    const refused = await said("ws_other_org");
    expect(refused).toContain("not a workspace of your organization");
    expect(await said("ws_nobody_knows")).toBe(refused);
    expect(db.requests).toEqual([]);
    // the row changed after it was sent
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.requests[0]!.fields = testSettings({ workspaceId: "ws_other_org" }) as unknown as RequestRow["fields"];
    db.requests[0]!.workspaceId = "ws_other_org";
    const dp = recordingPlane();
    await expect(prepare(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("not a workspace of your organization");
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toThrow("not a workspace of your organization");
    expect([dp.calls, db.environments]).toEqual([[], []]);
  });

  it("a request is sent only by a member of the workspace it is for: anyone else is refused before anything is kept or saved", async () => {
    db.state.outsiders.add("ws_2/asker");
    const dp = recordingPlane();
    const refusal = (workspaceId: string) =>
      submitRequest(db.store, PLATFORM, "asker", testSettings({ workspaceId }), null, dp.plane).then(
        () => "taken",
        (err: HttpError) => [err.status, err.message],
      );
    expect(await refusal("ws_2")).toEqual([400, "workspaceId: you are not a member of this workspace, so you can't ask for an environment for it"]);
    expect([db.requests, dp.calls]).toEqual([[], []]);
    // another org's workspace is refused as one, member or not: nothing is said about who is in it
    db.state.outsiders.add("ws_other_org/asker");
    expect(await refusal("ws_other_org")).toEqual([400, "workspaceId: not a workspace of your organization"]);
    expect([db.requests, dp.calls]).toEqual([[], []]);
    // a member of the workspace is not refused, though they are no member of another workspace of the org
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings({ workspaceId: "ws_1" }), null, dp.plane);
    expect(request).toMatchObject({ status: "pending", workspaceId: "ws_1" });
    expect(db.requests.map((row) => [row.workspaceId, row.requestedByUserId])).toEqual([["ws_1", "asker"]]);
  });

  it("a request is approved only while the person who asked is a member of its workspace: once they left, nothing is signed or saved", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.state.outsiders.add("ws_1/asker");
    const dp = recordingPlane();
    const left = "The person who asked for this is not a member of its workspace now, so it can't be approved. Nothing was changed. You can still reject it.";
    await expect(prepare(db.store, PLATFORM, "admin", request.id)).rejects.toMatchObject({ status: 400, message: left });
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane))).rejects.toMatchObject({ status: 400, message: left });
    expect([dp.calls, db.environments, db.live, db.audits, db.requests.map((row) => row.status)]).toEqual([[], [], [], [], ["pending"]]);
    // the approving admin's own membership is not what counts
    db.state.outsiders = new Set(["ws_1/admin"]);
    await approve(db.store, PLATFORM, "admin", request.id, db.vault(dp.plane));
    expect([dp.calls.map((call) => call.op), db.environments.map((entry) => [entry.key, entry.requestedByUserId]), db.requests]).toEqual([["approve"], [["acme-web", "asker"]], []]);
  });

  it("the approval screen lists a person who left the workspace in red, with every other reason it can't be approved; not once the vault has it", async () => {
    const shown = "The person who asked for this is not a member of its workspace now. You can still reject it.";
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const detail = () => requestDetail(db.store, PLATFORM, request.id, "admin");
    expect((await detail()).preview).toMatchObject({ ok: true });
    db.state.outsiders.add("ws_1/asker");
    expect((await detail()).preview).toEqual({ ok: false, problems: [shown] });
    // a token missing too: both are listed
    db.state.orgs = new Set([ORGS[0]!]);
    expect((await detail()).preview).toEqual({ ok: false, problems: [`${ORGS[1]}: your organization has no git token for this org, and none came with this request. Reject it and ask again with one`, shown] });
    // an approval cut short after the vault had it: approving only takes it off the queue, whoever is in the workspace now
    db.state.orgs = new Set(ORGS);
    db.state.outsiders.clear();
    db.state.failCommit = true;
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("transaction failed");
    db.state.outsiders.add("ws_1/asker");
    const cutShort = await detail();
    expect([cutShort.alreadyApproved, JSON.stringify(cutShort.preview).includes(shown)]).toEqual([true, false]);
    expect(await approve(db.store, PLATFORM, "other-admin", request.id, db.vault(PLANE))).toMatchObject({ id: request.id, status: "approved" });
  });

  it("the approval screen lists a request whose workspace is not one of the org's now in red; not once the vault has it", async () => {
    const shown = "This request's workspace is not one of your organization's now, so it can't be approved. You can still reject it.";
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const detail = () => requestDetail(db.store, PLATFORM, request.id, "admin");
    expect((await detail()).preview).toMatchObject({ ok: true });
    // the row changed after it was sent: its workspace is another org's
    const asSent = { fields: db.requests[0]!.fields, workspaceId: db.requests[0]!.workspaceId };
    db.requests[0]!.fields = testSettings({ workspaceId: "ws_other_org" }) as unknown as RequestRow["fields"];
    db.requests[0]!.workspaceId = "ws_other_org";
    const preview = (await detail()).preview;
    expect(preview).toMatchObject({ ok: false });
    expect(preview!.ok ? [] : preview!.problems).toContain(shown);
    // with a person who is no member of it, both are listed
    db.state.outsiders.add("ws_other_org/asker");
    const both = (await detail()).preview;
    expect(both!.ok ? [] : both!.problems.slice(-2)).toEqual([shown, "The person who asked for this is not a member of its workspace now. You can still reject it."]);
    db.state.outsiders.clear();
    // an approval cut short after the vault had it: approving only takes it off the queue, whatever the workspace is now
    Object.assign(db.requests[0]!, asSent);
    db.state.failCommit = true;
    await expect(approve(db.store, PLATFORM, "admin", request.id, db.vault(PLANE))).rejects.toThrow("transaction failed");
    db.requests[0]!.fields = testSettings({ workspaceId: "ws_other_org" }) as unknown as RequestRow["fields"];
    db.requests[0]!.workspaceId = "ws_other_org";
    const cutShort = await detail();
    expect([cutShort.alreadyApproved, JSON.stringify(cutShort.preview).includes(shown)]).toEqual([true, false]);
  });

  it("one org's git token is never counted for another: the same repository needs the other org's own", async () => {
    const repos = [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" as const }];
    // the first org has a token for github.com/acme-org
    expect((await submitRequest(db.store, PLATFORM, "asker", testSettings({ repos }))).orgTokens).toEqual({});
    const settings = testSettings({ name: "their-web", workspaceId: "ws_other_org", repos });
    const refused = await submitRequest(theirs, PLATFORM, "their-asker", settings).then(() => "taken", (err: Error) => err.message);
    expect(refused).toContain("github.com/acme-org: your organization has no git token for this org yet");
    // nothing tells the second org that somebody else has one
    expect(refused).not.toMatch(/other|another/);
    // nor does it have the logins that were set up by hand: they are the first org's
    const byHand = testSettings({ name: "their-web", workspaceId: "ws_other_org", repos: [{ url: "https://github.com/by-hand-org/tool.git", branch: "main", access: "r" }] });
    await expect(submitRequest(theirs, PLATFORM, "their-asker", byHand)).rejects.toThrow("github.com/by-hand-org: your organization has no git token for this org yet");
    expect(db.requests).toHaveLength(1);
  });

  it("a name is taken once for every org, and who has it is not said", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const repos = [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" as const }];
    const same = (): Promise<string> => submitRequest(theirs, PLATFORM, "their-asker", testSettings({ workspaceId: "ws_other_org", repos })).then(() => "taken", (err: Error) => err.message);
    expect(await same()).toBe('the name "acme-web" is already taken');
    await approve(db.store, PLATFORM, "admin", first.id, db.vault(PLANE));
    expect(await same()).toBe('the name "acme-web" is already taken');
  });

  it("the approver is told of a git org their own org has not used, whoever else uses it", async () => {
    // the first org's environment uses both git orgs
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approve(db.store, PLATFORM, "admin", first.id, db.vault(PLANE));
    const repos = [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" as const }];
    const sent = { org: "github.com/acme-org", box: testOrgTokenBox("theirs"), deviceSignature: "TEST-ONLY-signature" };
    const request = await submitRequest(
      theirs,
      PLATFORM,
      "their-asker",
      testSettings({ name: "their-web", workspaceId: "ws_other_org", repos }),
      { requestId: "0b9f3a52-1111-4222-8333-444455556666", tokens: [sent] },
      PLANE,
    );
    expect((await requestDetail(theirs, PLATFORM, request.id, "their-admin")).warnings!.isNew!.orgs).toEqual(["github.com/acme-org"]);
  });
});
