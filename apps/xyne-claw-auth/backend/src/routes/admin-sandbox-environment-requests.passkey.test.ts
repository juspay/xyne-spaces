/**
 * No sandbox environment action succeeds without a passkey proof the data plane accepted.
 *
 * The real routes, request code and data plane client, on a real Express app. Two things stand in: the data plane
 * (stand-in-data-plane.ts, which checks a proof for the action and the target it builds from the call's own body, once,
 * as plane/sandbox.rs does) and the request queue's table (kept in memory here). claw-auth checks no proof itself, so
 * whatever these routes refuse, the data plane refused.
 *
 * Every read of the org's list of git tokens takes a passkey of its own (sandbox-org-tokens-list on the org), in its own
 * header: `call` sends a fresh one for the person and their session's org unless a test names it (NO_LIST sends none).
 */
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => ({ dp: null as null | ReturnType<typeof import("../lib/sandbox-environment/stand-in-data-plane.js")["standInDataPlane"]>, calls: [] as string[] }));
/**
 * `members`: "<workspace>/<person>" for each person with an active identity in a Spaces workspace. `failDiscard`: the
 * next delete of a request just saved fails.
 */
const queue = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown> & { id: string; orgId: string; key: string; status: string }>, audits: [] as Array<{ eventType: string; actorUserId: string; metadata?: Record<string, unknown> }>, members: new Set<string>(), failDiscard: false }));

/** GitHub as anybody sees it with no login: what it was asked, and whether a login came with it. `silent`: it gives no answer. */
const github = vi.hoisted(() => ({ public: new Set(["acme-org/shared-lib"]), asked: [] as Array<{ url: string; login: boolean }>, silent: false }));

vi.mock("../lib/safe-fetch.js", () => ({
  // the one way out claw-auth has to GitHub here, through the egress proxy: whether a repository is public (repo-visibility.ts)
  providerFetch: vi.fn(async (url: string, hosts: readonly string[], init?: { headers?: Record<string, string> }) => {
    const { hostname, pathname } = new URL(url);
    github.asked.push({ url, login: Object.keys(init?.headers ?? {}).some((name) => name.toLowerCase() === "authorization") });
    if (hostname !== "api.github.com" || !hosts.includes(hostname)) throw new Error(`TEST-ONLY: no way out to ${hostname}`);
    if (github.silent) throw new Error("TEST-ONLY: GitHub gave no answer");
    const path = pathname.replace(/^\/repos\//, "");
    if (!github.public.has(path)) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify({ full_name: path, private: false }), { status: 200, headers: { "content-type": "application/json" } });
  }),
  internalFetch: vi.fn(async (url: string, init: { body?: string; headers?: Record<string, string> }) => {
    const path = new URL(url).pathname;
    plane.calls.push(path);
    const answer = await plane.dp!.handle(path, JSON.parse(init.body ?? "null") as Record<string, unknown>, init.headers?.["x-claw-scope-token"]);
    const reply = answer ?? { status: 404, body: { error: "not-here" } };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }),
}));
vi.mock("../lib/encryption-scope-token.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  mintEncryptionScopeToken: vi.fn((scope: { userId: string }) => `TEST-ONLY-scope-token:${scope.userId}`),
}));
// the Claw org each Spaces workspace is mapped to; a test may move one, and moves it back
const workspaceOrgs = vi.hoisted((): Record<string, string> => ({ ws_1: "org-1", ws_2: "org-1", ws_7: "org-1", ws_other: "org-2" }));
vi.mock("../lib/workspace-org.js", () => ({ workspaceOrgId: async (workspaceId: string) => workspaceOrgs[workspaceId] ?? null }));
vi.mock("../lib/service-assertion.js", () => ({ serviceAuthHeaders: vi.fn(() => ({})) }));
vi.mock("../config.js", async (original) => {
  const actual = (await original()) as { CONFIG: Record<string, unknown> };
  const set: Record<string, string> = { clawEncryptionUrl: "http://vault.test", clawDataPlaneUrl: "http://data-plane.test" };
  return { ...actual, CONFIG: new Proxy(actual.CONFIG, { get: (target, key) => (typeof key === "string" && key in set ? set[key] : Reflect.get(target, key)) }) };
});
// a signed-in browser session of the user and org the test names, as requireAuth sets them; the real header parsing of admin-passkey.ts runs
vi.mock("../middleware/require-auth.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  verifiedUser: (req: { headers: Record<string, string> }) => ({ userId: req.headers["x-user-id"], orgId: req.headers["x-org-id"], via: "session" }),
}));
vi.mock("../repositories/index.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  sandboxRepoConfigRequestRepository: {
    find: async (orgId: string, id: string) => queue.rows.find((row) => row.orgId === orgId && row.id === id) ?? null,
    list: async (orgId: string, status?: string) => queue.rows.filter((row) => row.orgId === orgId && (!status || row.status === status)),
    activeForKey: async (orgId: string, key: string) => queue.rows.find((row) => row.orgId === orgId && row.key === key) ?? null,
    waitingInAnyOrg: async (key: string) => queue.rows.find((row) => row.key === key)?.id ?? null,
    otherPending: async () => 0,
    workspacePlace: async () => null,
    isWorkspaceMember: async (workspaceId: string, userId: string) => queue.members.has(`${workspaceId}/${userId}`),
    people: async () => [],
    create: async (data: { id?: string; orgId: string; key: string }) => {
      const at = new Date(0);
      const row = { ...data, id: data.id ?? "req-new", status: "pending", reviewedByUserId: null, reviewedAt: null, reviewNote: null, files: null, filesFingerprint: null, createdAt: at, updatedAt: at };
      queue.rows.push(row);
      return row;
    },
    discard: async (orgId: string, id: string) => {
      if (queue.failDiscard) {
        queue.failDiscard = false;
        throw new Error("TEST-ONLY: the row could not be deleted");
      }
      const at = queue.rows.findIndex((row) => row.orgId === orgId && row.id === id && row.status === "pending");
      if (at < 0) return false;
      queue.rows.splice(at, 1);
      return true;
    },
    reject: async (orgId: string, input: { id: string; audit: (typeof queue.audits)[number] }, confirm: () => Promise<void>) => {
      const at = queue.rows.findIndex((row) => row.orgId === orgId && row.id === input.id);
      if (at < 0) return false;
      await confirm();
      queue.rows.splice(at, 1);
      queue.audits.push(input.audit);
      return true;
    },
    approve: async (orgId: string, input: { id: string; audit: (typeof queue.audits)[number] }, confirm: () => Promise<void>) => {
      const at = queue.rows.findIndex((row) => row.orgId === orgId && row.id === input.id);
      if (at < 0) return false;
      await confirm();
      queue.rows.splice(at, 1);
      queue.audits.push(input.audit);
      return true;
    },
  },
}));
const fixtures = await import("../lib/sandbox-environment/test-fixtures.js");
vi.mock("../lib/sandbox-environment/platform.js", async (original) => {
  const actual = (await original()) as typeof import("../lib/sandbox-environment/platform.js");
  // (the fixtures import platform.js themselves: loaded when asked, not here)
  const file = async () => (await import("../lib/sandbox-environment/test-fixtures.js")).TEST_PLATFORM_FILE;
  return { ...actual, loadSandboxEnvironmentPlatform: async () => actual.parseSandboxEnvironmentPlatform(await file()) };
});
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) }));
// Every person this test signs in is an admin of their session's org as claw-auth sees it (requireOrgAdmin at the
// mount, the routes' guard): what is checked here is the data plane's own admin list, in the call that acts.
vi.mock("../middleware/agent-acl.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  isOrgAdmin: vi.fn(async (userId: string, orgId: string | undefined) => !!userId && !!orgId),
}));

const { standInDataPlane, standInEnvironment } = await import("../lib/sandbox-environment/stand-in-data-plane.js");
const { environmentApproval, environmentFieldProblems } = await import("xyne-claw-shared/sandbox-env/environment-approval");
const { gatewayOrgsOf } = await import("xyne-claw-shared/sandbox-env/repo-orgs");
const { environmentAskHash, profileEditAskHash } = await import("xyne-claw-shared/sandbox-env/asks");
const { addedRepos, editedConfig, isAllowedChange, profileChanges } = await import("xyne-claw-shared/sandbox-env/profile-changes");
const { canonicalApproval, sandboxEnvApproveTargetOf, sandboxProfileEditTarget, sandboxProfileConfigHash } = await import("xyne-claw-shared/sandbox-env/passkey-actions");
type Approval = import("xyne-claw-shared/sandbox-env/passkey-actions").SandboxEnvApproval;
type Edit = import("xyne-claw-shared/sandbox-env/passkey-actions").SandboxProfileEdit;

const APPROVE = "sandbox-env-approve";
const DOWNLOAD = "sandbox-env-download";
const REJECT = "sandbox-env-reject";
const REPLACE = "sandbox-org-token-replace";
const COPY = "sandbox-org-token-copy";
const LIST = "sandbox-org-tokens-list";
const LIST_PATH = "/v1/sandbox-org-tokens/list";
const EDIT = "sandbox-profile-edit";
/** The orgs of testSettings()'s two repositories. */
const ORGS = ["git.example.net/acme", "github.com/acme-org"];
const ID = "0b9f3a52-1111-4222-8333-444455556666";
/** TEST ONLY: a git org token as a browser sends it; nothing here opens its box. */
const box = fixtures.testOrgTokenBox;
const token = (what: string) => ({ box: box(what), deviceSignature: "TEST-ONLY-signature" });
const hashOf = (what: string): string => createHash("sha256").update(box(what), "utf8").digest("hex");

describe("sandbox environment actions and the data plane's passkey check", () => {
  let base = "";
  let close: () => void;

  beforeAll(async () => {
    const express = (await import("express")).default;
    const { adminSandboxEnvironmentRequestsRouter } = await import("./admin-sandbox-environment-requests.js");
    const { errorMiddleware } = await import("../lib/http.js");
    const { enterAs } = await import("../acl/principal.js");
    const app = express();
    app.use(express.json());
    // stand-in for requireAuth: the session's person in its org, as the guard's principal
    app.use("/requests", (req, _res, next) => {
      const userId = String(req.headers["x-user-id"] ?? "");
      const orgId = String(req.headers["x-org-id"] ?? "");
      enterAs(req, { kind: "user", userId, ids: [userId], orgId: orgId || undefined }, next);
    }, adminSandboxEnvironmentRequestsRouter);
    app.use(errorMiddleware);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/requests`;
    close = () => server.close();
  });
  afterAll(() => close());
  beforeEach(() => {
    plane.dp = standInDataPlane();
    for (const org of ORGS) plane.dp.orgTokens.set(`org-1:${org}`, { box: box(`old ${org}`), version: 1, requestedBy: "asker", approvedBy: "admin", approvedAt: new Date(0).toISOString() });
    plane.calls.length = 0;
    queue.audits.length = 0;
    queue.members = new Set(["ws_1/asker"]);
    queue.failDiscard = false;
    const at = new Date(0);
    queue.rows = [
      { id: "req-1", orgId: "org-1", key: "acme-web", workspaceId: "ws_1", fields: fixtures.testSettings(), status: "pending", requestedByUserId: "asker", reviewedByUserId: null, reviewedAt: null, reviewNote: null, files: null, filesFingerprint: null, createdAt: at, updatedAt: at },
    ];
    return signed();
  });

  /** The data plane keeps what the first waiting request's person signed, for the form as the queue has it. */
  const signed = async (by = "asker") => {
    const { id, key, fields } = queue.rows[0]!;
    plane.dp!.asks.set(`org-1:${key}:${id}`, { hash: await environmentAskHash({ requestId: id, fields }), by });
  };
  const ask = async (requestId: string, fields: unknown) => ({ hash: await environmentAskHash({ requestId, fields }), deviceSignature: "TEST-ONLY-signature" });

  type Proof = ReturnType<NonNullable<typeof plane.dp>["passkey"]>;
  /** A proof in the header the browser sends it in (base64url parts, as admin-passkey.ts reads them). */
  const header = (proof: Proof) => ({ "x-claw-admin-passkey": Buffer.from(JSON.stringify(proof)).toString("base64url") });
  /** A proof for reading the org's list of git tokens, in the header the browser sends that one in. */
  const listHeader = (proof: Proof) => ({ "x-claw-org-tokens-passkey": Buffer.from(JSON.stringify(proof)).toString("base64url") });
  /** No passkey for the org's list of git tokens. */
  const NO_LIST = { "x-claw-org-tokens-passkey": "" };
  /** How many times the data plane was asked for the org's list of git tokens. */
  const listReads = () => plane.calls.filter((path) => path === LIST_PATH).length;
  const call = async (method: string, path: string, user: string, headers: Record<string, string> = {}, body?: unknown) => {
    const org = headers["x-org-id"] ?? "org-1";
    const list = "x-claw-org-tokens-passkey" in headers ? {} : listHeader(plane.dp!.passkey(user, LIST, org, org));
    const sent: Record<string, string> = { "content-type": "application/json", "x-user-id": user, "x-org-id": "org-1", ...list, ...headers };
    if (sent["x-claw-org-tokens-passkey"] === "") delete sent["x-claw-org-tokens-passkey"];
    const res = await fetch(`${base}${path}`, { method, headers: sent, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    return { status: res.status, text, json: () => JSON.parse(text) as { data: Record<string, unknown>; code?: string; error?: string } };
  };
  const targetOf = (approval: Approval) => sandboxEnvApproveTargetOf(approval.settings.requestId, createHash("sha256").update(canonicalApproval(approval)).digest("hex"));
  const prepare = async (user = "admin") => {
    const res = await call("POST", "/req-1/approval", user, {}, {});
    expect(res.status).toBe(200);
    return res.json().data as unknown as { approval: Approval };
  };
  /** A rejection (or a withdrawal) with `user`'s passkey for exactly this request. */
  const reject = (id: string, user = "admin") => call("POST", `/${id}/reject`, user, header(plane.dp!.passkey(user, REJECT, id)), {});

  it("approves and downloads with a proof for exactly that, and each proof works once", async () => {
    const { approval } = await prepare();
    expect(plane.dp!.profiles.size).toBe(0);
    const approved = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
    expect([approved.status, approved.json().data["status"]]).toEqual([200, "approved"]);
    // what the vault keeps is what the admin's browser was given, file by file
    const kept = plane.dp!.profiles.get("org-1:acme-web")!;
    expect([kept.config, kept.environment!.files, kept.environment!.requestedByUserId, kept.environment!.approvedByUserId]).toEqual([approval.config, approval.files, "asker", "admin"]);
    expect([queue.rows, queue.audits.map((entry) => [entry.eventType, entry.actorUserId])]).toEqual([[], [["SANDBOX_ENVIRONMENT_APPROVED", "admin"]]]);

    const proof = header(plane.dp!.passkey("admin", DOWNLOAD, "req-1"));
    const files = await call("GET", "/req-1/files", "admin", proof);
    expect(files.status).toBe(200);
    expect((files.json().data["files"] as Array<{ path: string; content: string }>).map((file) => [file.path, file.content])).toEqual(Object.entries(approval.files));
    expect((await call("GET", "/req-1/files", "admin", proof)).status).toBe(403);
    expect((await call("GET", "/req-1/files.tar", "admin", header(plane.dp!.passkey("admin", DOWNLOAD, "req-1")))).status).toBe(200);
    // claw-auth asked for no check of its own
    expect(plane.calls).not.toContain("/v1/devices/admin-confirm");
  });

  it("prepares exactly what the approver's browser makes of the detail it showed, with git tokens and timeouts and without", async () => {
    const shown = async () => (await call("GET", "/req-1", "admin")).json().data as Record<string, unknown> & { id: string; orgTokens: Record<string, string>; orgs: Array<{ org: string; state: string }>; requestedBy: { id: string }; preview: { files: Array<{ path: string; content: string }> } };
    const check = async (tokens: Record<string, string>) => {
      const detail = await shown();
      // what the dashboard compares before it asks for a passkey (sandboxEnvironmentRequestsService.ts)
      const fields = detail["fields"] as { name: string; workspaceId: string; repos: Array<{ url: string }>; orgTokens?: unknown };
      expect(environmentFieldProblems(fields)).toEqual([]);
      expect([detail["kind"], detail["alreadyApproved"], detail["edit"], detail["name"], detail["workspaceId"], detail.orgTokens, fields.orgTokens ?? {}]).toEqual(["environment", false, null, fields.name, fields.workspaceId, tokens, tokens]);
      expect(detail.orgs.map((entry) => entry.org)).toEqual(gatewayOrgsOf(fields.repos.map((repo) => repo.url)));
      expect(detail.orgs.filter((entry) => entry.state === "new-token").map((entry) => entry.org)).toEqual(Object.keys(tokens));
      const files = detail.preview.files.map(({ path, content }) => ({ path, content, sha256: createHash("sha256").update(content).digest("hex") }));
      expect(await prepare()).toEqual({ approval: environmentApproval({ requestId: detail.id, fields, files, requestedBy: detail.requestedBy.id }) });
    };
    await check({});
    const tokens = { [ORGS[1]!]: hashOf("new") };
    plane.dp!.orgTokens.delete(`org-1:${ORGS[1]!}`);
    Object.assign(queue.rows[0]!, { fields: { ...fixtures.testSettings({ sessionTimeoutMs: 5_400_000, idleTimeoutMs: 60_000, ports: {} }), orgTokens: tokens } });
    await check(tokens);
  });

  it("approves nothing with no proof, or one the data plane did not accept: the request stays, the vault has nothing", async () => {
    const { approval } = await prepare();
    const target = targetOf(approval);
    const other = { ...approval, settings: { ...approval.settings, network: "none" as const } };
    const used = plane.dp!.passkey("admin", APPROVE, "req-1:used");
    // what each is refused with: no proof never leaves claw-auth, every other one is the data plane's refusal
    const proofs: Record<string, [Record<string, string>, string]> = {
      none: [{}, "admin-passkey-required"],
      "not a proof": [{ "x-claw-admin-passkey": "bm90LWEtcHJvb2Y" }, "admin-passkey-required"],
      "a challenge never given": [header({ ...used, challenge: "bm90LWdpdmVu" }), "challenge-unknown"],
      "for the download": [header(plane.dp!.passkey("admin", DOWNLOAD, target)), "challenge-wrong-action"],
      "for another request": [header(plane.dp!.passkey("admin", APPROVE, target.replace("req-1", "req-2"))), "challenge-wrong-action"],
      "for other settings": [header(plane.dp!.passkey("admin", APPROVE, targetOf(other))), "challenge-wrong-action"],
      "for other files": [header(plane.dp!.passkey("admin", APPROVE, targetOf({ ...approval, files: { ...approval.files, "extra.yaml": "kind: x\n" } }))), "challenge-wrong-action"],
      "for another requester": [header(plane.dp!.passkey("admin", APPROVE, targetOf({ ...approval, requestedBy: "someone-else" }))), "challenge-wrong-action"],
      "another admin's": [header(plane.dp!.passkey("other-admin", APPROVE, target)), "challenge-not-yours"],
    };
    for (const [what, [headers, reason]] of Object.entries(proofs)) {
      plane.calls.length = 0;
      const res = await call("POST", "/req-1/approve", "admin", headers, {});
      expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
      expect(plane.calls.includes("/v1/sandbox-env/approve"), what).toBe(reason !== "admin-passkey-required");
      expect([plane.dp!.profiles.size, queue.rows.map((row) => row.status), queue.audits], what).toEqual([0, ["pending"], []]);
    }
    // the settings changed after they were shown: the proof for what was shown no longer fits
    (queue.rows[0]!.fields as Record<string, unknown>)["description"] = "changed after it was shown";
    const changed = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, target)), {});
    expect([changed.status, changed.json().code]).toEqual([403, "challenge-wrong-action"]);
    expect([plane.dp!.profiles.size, queue.rows.length]).toEqual([0, 1]);
  });

  it("says in plain words when the passkey's person is no admin of the org, and changes nothing", async () => {
    const { approval } = await prepare();
    const approveProof = () => header(plane.dp!.passkey("admin", APPROVE, targetOf(approval)));
    const refused = (res: Awaited<ReturnType<typeof call>>) => expect([res.status, res.json().code, res.json().error]).toEqual([403, "not-an-org-admin", expect.stringContaining("only an admin of your organization may do this")]);
    // nobody here is one, or the admin is one of another org only
    for (const orgAdmins of [{ "org-1": ["other-admin"] }, {}, { "org-2": ["admin"] }] as Array<Record<string, string[]>>) {
      plane.dp!.state.orgAdmins = orgAdmins;
      refused(await call("POST", "/req-1/approve", "admin", approveProof(), {}));
      refused(await call("POST", "/org-tokens/copy", "admin", header(plane.dp!.passkey("admin", COPY, ORGS[0]!)), { org: ORGS[0] }));
      // nor reject the request with their passkey (what the data plane keeps for it stays), or list the org's git tokens
      refused(await reject("req-1"));
      refused(await call("GET", "/org-tokens", "admin"));
      expect(plane.dp!.asks.has("org-1:acme-web:req-1")).toBe(true);
      expect([plane.dp!.profiles.size, queue.rows.map((row) => row.status), queue.audits]).toEqual([0, ["pending"], []]);
    }
    // an approved one's files
    plane.dp!.state.orgAdmins = { "org-1": ["admin"] };
    expect((await call("POST", "/req-1/approve", "admin", approveProof(), {})).status).toBe(200);
    plane.dp!.state.orgAdmins = {};
    refused(await call("GET", "/req-1/files", "admin", header(plane.dp!.passkey("admin", DOWNLOAD, "req-1"))));
  });

  it("approves only what the person named as the one who asked has signed: not for another person, nothing else, and not unsigned", async () => {
    const { asks } = plane.dp!;
    const place = "org-1:acme-web:req-1";
    const own = asks.get(place)!;
    const tries: Record<string, [() => Promise<unknown> | void, string]> = {
      // the admin asked, and claw-auth names somebody else, so that they could approve it alone
      "the approver's own, under another name": [() => signed("admin"), "asked-by-another"],
      "something else than was signed": [() => void asks.set(place, { ...own, hash: "0".repeat(64) }), "ask-changed"],
      "nothing signed": [() => void asks.delete(place), "ask-missing"],
    };
    for (const [what, [change, code]] of Object.entries(tries)) {
      await change();
      const { approval } = await prepare();
      const res = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
      expect([res.status, res.json().code, plane.dp!.profiles.size, queue.rows.length, queue.audits], what).toEqual([409, code, 0, 1, []]);
    }
    await signed();
    const { approval } = await prepare();
    expect((await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {})).status).toBe(200);
  });

  it("gives an admin of another org nothing of this one, with any passkey: no request, file, token or profile", async () => {
    const theirs = { "x-org-id": "org-2" };
    plane.dp!.state.orgAdmins = { "org-1": ["admin"], "org-2": ["their-admin"] };
    plane.dp!.addProfile(standInEnvironment("team-web", { slug: "team-web", name: "Team web", description: "", repoUrl: "https://github.com/acme-org/web.git", defaultBranch: "main", workDir: "/workspace/web", template: "team-web-workspace-template", steps: [] }, { workspaceId: "ws_1" }));
    const passkeys = (action: string, target: string) => ({ ...theirs, ...header(plane.dp!.passkey("their-admin", action, target, "org-2")) });
    const { approval } = await prepare();
    const tries = async () => {
      const state = () => JSON.stringify([queue.rows, queue.audits, [...plane.dp!.profiles], [...plane.dp!.orgTokens]]);
      const before = state();
      const answers = {
        detail: await call("GET", "/req-1", "their-admin", theirs),
        prepare: await call("POST", "/req-1/approval", "their-admin", theirs, {}),
        approve: await call("POST", "/req-1/approve", "their-admin", passkeys(APPROVE, targetOf(approval)), {}),
        reject: await call("POST", "/req-1/reject", "their-admin", passkeys(REJECT, "req-1"), {}),
        files: await call("GET", "/req-1/files", "their-admin", passkeys(DOWNLOAD, "req-1")),
        tar: await call("GET", "/req-1/files.tar", "their-admin", passkeys(DOWNLOAD, "req-1")),
        copy: await call("POST", "/org-tokens/copy", "their-admin", passkeys(COPY, ORGS[0]!), { org: ORGS[0] }),
        replace: await call("POST", "/org-tokens/replace", "their-admin", theirs, { org: ORGS[0], requestId: ID, ...token("theirs") }),
      };
      expect(Object.fromEntries(Object.entries(answers).map(([what, res]) => [what, res.status]))).toEqual(Object.fromEntries(Object.keys(answers).map((what) => [what, 404])));
      expect(state()).toBe(before);
      const seen = [await call("GET", "/", "their-admin", theirs), await call("GET", "/org-tokens", "their-admin", theirs), await call("GET", "/profiles/team-web", "their-admin", theirs), ...Object.values(answers)].map((res) => res.text).join();
      for (const text of ["asker", "acme-org", box(`old ${ORGS[0]!}`)]) expect(seen).not.toContain(text);
    };
    await tries();
    expect((await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {})).status).toBe(200);
    await tries();
    // the form: the first org's tokens don't count for the second; the repository is private, so it is off the disk
    const repos = ["https://github.com/acme-org/web.git"];
    const create = await call("POST", "/orgs", "their-admin", theirs, { repos });
    expect(create.json().data).toMatchObject({
      orgs: [{ org: "github.com/acme-org", state: "missing" }],
      refused: [],
      offDisk: [{ url: repos[0], warning: expect.stringContaining("not put on the disk (GitHub does not show it to somebody who is not signed in: it is private, or there is no repository of that name)") }],
    });
    const added = await call("POST", "/orgs", "their-admin", theirs, { repos, forEdit: true });
    expect(added.json().data["orgs"]).toEqual([{ org: "github.com/acme-org", state: "missing" }]);
    // an admin whose session names no org gets nothing at all (no org admin: the guard answers 404)
    expect((await call("GET", "/", "their-admin", { "x-org-id": "" })).status).toBe(404);
  });

  it("refuses the person who asked, with any proof", async () => {
    const { approval } = await prepare();
    expect((await call("POST", "/req-1/approval", "asker", {}, {})).status).toBe(403);
    expect((await call("POST", "/req-1/approve", "asker", header(plane.dp!.passkey("asker", APPROVE, targetOf(approval))), {})).status).toBe(403);
    expect([plane.dp!.profiles.size, queue.rows.length]).toEqual([0, 1]);
  });

  it("gives no file with no proof, or one the data plane did not accept", async () => {
    const { approval } = await prepare();
    await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
    // a part of the builder file: no file's text is in any of these answers
    const part = "|https://github.com/acme-org/shared-lib.git|";
    expect(Object.values(approval.files).some((text) => text.includes(part))).toBe(true);
    for (const path of ["/req-1/files", "/req-1/files.tar"]) {
      const proofs: Record<string, [Record<string, string>, string]> = {
        none: [{}, "admin-passkey-required"],
        "for the approval": [header(plane.dp!.passkey("admin", APPROVE, "req-1")), "challenge-wrong-action"],
        "for another request": [header(plane.dp!.passkey("admin", DOWNLOAD, "req-2")), "challenge-wrong-action"],
        "another admin's": [header(plane.dp!.passkey("other-admin", DOWNLOAD, "req-1")), "challenge-not-yours"],
      };
      for (const [what, [headers, reason]] of Object.entries(proofs)) {
        const res = await call("GET", path, "admin", headers);
        expect([res.status, res.json().code ?? res.json().error], `${path} ${what}`).toEqual([403, reason]);
        expect(res.text).not.toContain(part);
      }
    }
    // the list and the detail need no proof, and show no file text
    for (const res of [await call("GET", "/", "admin", NO_LIST), await call("GET", "/req-1", "admin", NO_LIST)]) {
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(part);
    }
  });

  it("replaces an org's token with a proof for exactly that request, org and box, by another admin than the one who typed it", async () => {
    const org = ORGS[0]!;
    const asked = await call("POST", "/org-tokens/replace", "asker", {}, { org, requestId: ID, ...token("new") });
    expect([asked.status, asked.json().data["kind"], asked.json().data["orgTokens"], asked.text.includes(box("new"))]).toEqual([200, "org-token", { [org]: hashOf("new") }, false]);
    const target = `${ID}:${org}:${hashOf("new")}`;
    const proofs: Record<string, [string, Record<string, string>, string]> = {
      none: ["admin", {}, "admin-passkey-required"],
      "for the copy": ["admin", header(plane.dp!.passkey("admin", COPY, target)), "challenge-wrong-action"],
      "for an approval": ["admin", header(plane.dp!.passkey("admin", APPROVE, target)), "challenge-wrong-action"],
      "for another org": ["admin", header(plane.dp!.passkey("admin", REPLACE, `${ID}:${ORGS[1]}:${hashOf("new")}`)), "challenge-wrong-action"],
      "for another request": ["admin", header(plane.dp!.passkey("admin", REPLACE, `req-1:${org}:${hashOf("new")}`)), "challenge-wrong-action"],
      "for another token": ["admin", header(plane.dp!.passkey("admin", REPLACE, `${ID}:${org}:${hashOf("other")}`)), "challenge-wrong-action"],
      "for no token": ["admin", header(plane.dp!.passkey("admin", REPLACE, `${ID}:${org}`)), "challenge-wrong-action"],
      "another admin's": ["admin", header(plane.dp!.passkey("other-admin", REPLACE, target)), "challenge-not-yours"],
      "the asker's own": ["asker", header(plane.dp!.passkey("asker", REPLACE, target)), "self-approval"],
    };
    for (const [what, [user, headers, reason]] of Object.entries(proofs)) {
      const res = await call("POST", `/${ID}/approve`, user, headers, {});
      expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
      expect([plane.dp!.orgTokens.get(`org-1:${org}`)!.version, queue.rows.length, queue.audits], what).toEqual([1, 2, []]);
    }
    const proof = header(plane.dp!.passkey("admin", REPLACE, target));
    expect((await call("POST", `/${ID}/approve`, "admin", proof, {})).status).toBe(200);
    expect(plane.dp!.orgTokens.get(`org-1:${org}`)).toMatchObject({ box: box("new"), version: 2, requestedBy: "asker", approvedBy: "admin" });
    expect([queue.rows.map((row) => row.id), queue.audits.map((entry) => entry.eventType), plane.dp!.pendingTokens.size]).toEqual([["req-1"], ["SANDBOX_ORG_TOKEN_REPLACED"], 0]);
    expect((await call("POST", `/${ID}/approve`, "admin", proof, {})).status).toBe(404);
  });

  it("copies an org's token for the gateway with a proof for exactly that org; never with the files of an environment", async () => {
    const org = ORGS[1]!;
    const held = box(`old ${org}`);
    const content = JSON.stringify({ v: 2, box: held, sig: "TEST-ONLY.vault.signature" });
    const proofs: Record<string, [Record<string, string>, string]> = {
      none: [{}, "admin-passkey-required"],
      "for the files": [header(plane.dp!.passkey("admin", DOWNLOAD, org)), "challenge-wrong-action"],
      "for another org": [header(plane.dp!.passkey("admin", COPY, ORGS[0]!)), "challenge-wrong-action"],
      "another admin's": [header(plane.dp!.passkey("other-admin", COPY, org)), "challenge-not-yours"],
    };
    for (const [what, [headers, reason]] of Object.entries(proofs)) {
      const res = await call("POST", "/org-tokens/copy", "admin", headers, { org });
      expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
      expect(res.text).not.toContain(held);
    }
    const proof = header(plane.dp!.passkey("admin", COPY, org));
    const copied = await call("POST", "/org-tokens/copy", "admin", proof, { org });
    expect([copied.status, copied.json().data]).toEqual([200, { org, file: "org-1.github.com.acme-org.kms", content, version: 1 }]);
    expect((await call("POST", "/org-tokens/copy", "admin", proof, { org })).status).toBe(403);
    const list = await call("GET", "/org-tokens", "admin");
    expect((list.json().data["orgs"] as Array<{ org: string }>).map((entry) => entry.org)).toEqual(ORGS);
    expect([list.text.includes(held), list.text.includes("v2.1.")]).toEqual([false, false]);
  });

  describe("a request the data plane does not keep", () => {
    /** testSettings()'s request, bringing a token for each of its orgs (neither has one): the second one's signature is `second`. */
    const send = async (second = "TEST-ONLY-signature") => {
      for (const org of ORGS) plane.dp!.orgTokens.delete(`org-1:${org}`);
      const form = fixtures.testSettings();
      const orgTokens = [
        { org: ORGS[0]!, box: box("first"), deviceSignature: "TEST-ONLY-signature" },
        { org: ORGS[1]!, box: box("second"), deviceSignature: second },
      ];
      return call("POST", "/", "asker", {}, { fields: form, requestId: ID, ask: await ask(ID, { ...form, orgTokens: { [ORGS[0]!]: hashOf("first"), [ORGS[1]!]: hashOf("second") } }), orgTokens });
    };
    /** Everything the data plane keeps for the request, and claw-auth's row of it. */
    const left = () => [[...plane.dp!.asks.keys()].filter((place) => place.includes(ID)), [...plane.dp!.pendingTokens.keys()].filter((place) => place.includes(ID)), queue.rows.filter((row) => row.id === ID)];

    beforeEach(() => {
      queue.rows = [];
      plane.dp!.asks.clear();
    });

    it("leaves nothing on either side: a refused second token keeps neither the ask nor the first token, and no row is saved", async () => {
      plane.dp!.state.refusedSignatures.add("TEST-ONLY-bad-signature");
      const refused = await send("TEST-ONLY-bad-signature");
      expect([refused.status, refused.json().code]).toEqual([403, "signature-wrong-key"]);
      expect(left()).toEqual([[], [], []]);
      // nor when the data plane can't be reached
      plane.dp!.state.unreachable = true;
      expect((await send()).status).toBe(502);
      plane.dp!.state.unreachable = false;
      expect(left()).toEqual([[], [], []]);
      // the same id, signed right: the ask and both tokens kept, the row saved
      expect((await send()).status).toBe(200);
      expect(left()).toEqual([[`org-1:acme-web:${ID}`], ORGS.map((org) => `org-1:acme-web:${ID}:${org}`), [expect.objectContaining({ id: ID, status: "pending" })]]);
    });

    it("when its row can't be deleted either: the row waits with nothing kept for it, can't be approved, and an admin's reject removes it", async () => {
      plane.dp!.state.refusedSignatures.add("TEST-ONLY-bad-signature");
      queue.failDiscard = true;
      expect((await send("TEST-ONLY-bad-signature")).status).toBe(403);
      expect(left()).toEqual([[], [], [expect.objectContaining({ id: ID, status: "pending" })]]);
      // the approval is made from the row, and the data plane has no ask for it
      const prepared = await call("POST", `/${ID}/approval`, "admin", {}, {});
      expect(prepared.status).toBe(200);
      const { approval } = prepared.json().data as unknown as { approval: Approval };
      const approved = await call("POST", `/${ID}/approve`, "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
      expect([approved.status, approved.json().code, plane.dp!.profiles.size]).toEqual([409, "ask-missing", 0]);
      // a reject of a request the data plane keeps nothing for
      expect((await reject(ID)).status).toBe(200);
      expect([left(), queue.audits.map((entry) => entry.eventType)]).toEqual([[[], [], []], ["SANDBOX_ENVIRONMENT_REJECTED"]]);
    });
  });

  it("takes a request only from a member of the workspace it is for: anyone else is refused and nothing is kept or saved", async () => {
    queue.rows = [];
    plane.dp!.asks.clear();
    const form = fixtures.testSettings();
    const send = async (user: string) => call("POST", "/", user, {}, { fields: form, requestId: ID, ask: await ask(ID, form) });
    const outsider = await send("outside-admin");
    expect([outsider.status, outsider.json().error]).toEqual([400, "workspaceId: you are not a member of this workspace, so you can't ask for an environment for it"]);
    expect([queue.rows, plane.dp!.asks.size, plane.dp!.pendingTokens.size]).toEqual([[], 0, 0]);
    // a member: sent and kept
    expect((await send("asker")).status).toBe(200);
    expect(queue.rows.map((row) => [row["workspaceId"], row["requestedByUserId"]])).toEqual([["ws_1", "asker"]]);
  });

  it("keeps a request's new org token only with its approval: the passkey covers the org and the token's box, and a rejection drops the token", async () => {
    const form0 = () => fixtures.testSettings();
    github.asked = [];
    const org = ORGS[1]!;
    plane.dp!.orgTokens.delete(`org-1:${org}`);
    queue.rows = [];
    // the form asks which orgs need a token; the key to encrypt one with is never claw-auth's to give
    const choices = await call("POST", "/orgs", "asker", {}, { repos: fixtures.testSettings().repos.map((repo) => repo.url) });
    expect(choices.json().data).toEqual({
      clawOrg: "org-1",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      orgs: [
        { org: ORGS[0], state: "has-token" },
        { org, state: "missing" },
      ],
      refused: [],
      // the main repository is on a Bitbucket server; the other one is public, so its builder clones it
      offDisk: [{ url: form0().repos[0]!.url, warning: expect.stringContaining("not put on the disk (it is on git.example.net, not on GitHub)") }],
      emptyDisk: null,
    });
    // GitHub was asked with no login, about the github.com repository only
    expect(github.asked).toEqual([{ url: "https://api.github.com/repos/acme-org/shared-lib", login: false }]);
    const form = fixtures.testSettings();
    const submit = async () => call("POST", "/", "asker", {}, { fields: form, requestId: ID, ask: await ask(ID, { ...form, orgTokens: { [org]: hashOf("first") } }), orgTokens: [{ org, ...token("first") }] });
    const noToken = await call("POST", "/", "asker", {}, { fields: form, requestId: ID, ask: await ask(ID, form) });
    expect([noToken.status, noToken.json().error]).toEqual([400, expect.stringContaining(`${org}: your organization has no git token for this org yet`)]);
    plane.dp!.asks.clear();
    expect((await submit()).status).toBe(200);
    expect([[...plane.dp!.pendingTokens.keys()], [...plane.dp!.asks.keys()]]).toEqual([[`org-1:acme-web:${ID}:${org}`], [`org-1:acme-web:${ID}`]]);
    expect((await reject(ID)).status).toBe(200);
    expect(plane.dp!.asks.size).toBe(0);
    expect([plane.dp!.pendingTokens.size, plane.dp!.orgTokens.has(`org-1:${org}`), queue.rows]).toEqual([0, false, []]);

    expect((await submit()).status).toBe(200);
    const prepared = (await call("POST", `/${ID}/approval`, "admin", {}, {})).json().data as unknown as { approval: Approval };
    expect(prepared.approval.settings.orgTokens).toEqual({ [org]: hashOf("first") });
    const { orgTokens: _orgs, ...without } = prepared.approval.settings;
    const unseen = await call("POST", `/${ID}/approve`, "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf({ ...prepared.approval, settings: without }))), {});
    expect([unseen.status, unseen.json().code, plane.dp!.orgTokens.has(`org-1:${org}`)]).toEqual([403, "challenge-wrong-action", false]);
    // claw-auth names another token than the one that was typed, and shows the admin that: the data plane has the box
    const fields = queue.rows[0]!.fields as { orgTokens: Record<string, string> };
    queue.rows[0]!.fields = { ...fields, orgTokens: { [org]: hashOf("other") } };
    const swapped = (await call("POST", `/${ID}/approval`, "admin", {}, {})).json().data as unknown as { approval: Approval };
    const changed = await call("POST", `/${ID}/approve`, "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(swapped.approval))), {});
    expect([changed.status, changed.json().code, plane.dp!.orgTokens.has(`org-1:${org}`), queue.rows.length]).toEqual([409, "ask-changed", false, 1]);
    queue.rows[0]!.fields = fields;
    const approved = await call("POST", `/${ID}/approve`, "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(prepared.approval))), {});
    expect([approved.status, approved.json().data["orgTokens"]]).toEqual([200, { [org]: hashOf("first") }]);
    expect(plane.dp!.orgTokens.get(`org-1:${org}`)).toMatchObject({ box: box("first"), version: 1, requestedBy: "asker", approvedBy: "admin" });
    const files = await call("GET", `/${ID}/files`, "admin", header(plane.dp!.passkey("admin", DOWNLOAD, ID)));
    expect([files.status, files.text.includes(box("first")), files.text.includes(".kms")]).toEqual([200, false, false]);
  });

  it("rejects, or withdraws, only with a passkey for exactly that request: otherwise nothing is dropped or deleted", async () => {
    const used = plane.dp!.passkey("admin", REJECT, "req-1:used");
    const { approval } = await prepare();
    // what each is refused with: no proof never leaves claw-auth, every other one is the data plane's refusal
    const proofs: Record<string, [Record<string, string>, string]> = {
      none: [{}, "admin-passkey-required"],
      "not a proof": [{ "x-claw-admin-passkey": "bm90LWEtcHJvb2Y" }, "admin-passkey-required"],
      "a challenge never given": [header({ ...used, challenge: "bm90LWdpdmVu" }), "challenge-unknown"],
      "for the approval": [header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), "challenge-wrong-action"],
      "for the download": [header(plane.dp!.passkey("admin", DOWNLOAD, "req-1")), "challenge-wrong-action"],
      "for another request": [header(plane.dp!.passkey("admin", REJECT, "req-2")), "challenge-wrong-action"],
      "another admin's": [header(plane.dp!.passkey("other-admin", REJECT, "req-1")), "challenge-not-yours"],
    };
    for (const [what, [headers, reason]] of Object.entries(proofs)) {
      plane.calls.length = 0;
      const res = await call("POST", "/req-1/reject", "admin", headers, {});
      expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
      expect(plane.calls.includes("/v1/sandbox-env/reject"), what).toBe(reason !== "admin-passkey-required");
      expect([plane.dp!.asks.has("org-1:acme-web:req-1"), queue.rows.map((row) => row.status), queue.audits], what).toEqual([true, ["pending"], []]);
    }
    // the right one, from an admin who is no longer on the org's list
    plane.dp!.state.orgAdmins = { "org-1": ["other-admin"] };
    const notOne = await reject("req-1");
    expect([notOne.status, notOne.json().code, plane.dp!.asks.has("org-1:acme-web:req-1"), queue.rows.length]).toEqual([403, "not-an-org-admin", true, 1]);
    plane.dp!.state.orgAdmins = { "org-1": ["admin", "other-admin", "asker"] };
    // the person who asked withdraws it with their own passkey
    const proof = header(plane.dp!.passkey("asker", REJECT, "req-1"));
    const withdrawn = await call("POST", "/req-1/reject", "asker", proof, {});
    expect([withdrawn.status, withdrawn.json().data["status"], plane.dp!.asks.size, queue.rows]).toEqual([200, "rejected", 0, []]);
    expect(queue.audits.map((entry) => [entry.eventType, entry.actorUserId])).toEqual([["SANDBOX_ENVIRONMENT_REJECTED", "asker"]]);
  });

  it("reads the org's git token list only with a passkey for exactly that, each time: no other passkey, org or person's", async () => {
    const tokensOf = (user: string, headers: Record<string, string>) => call("GET", "/org-tokens", user, headers);
    const used = plane.dp!.passkey("admin", LIST, "org-1");
    const first = await tokensOf("admin", listHeader(used));
    expect([first.status, (first.json().data["orgs"] as Array<{ org: string }>).map((entry) => entry.org)]).toEqual([200, ORGS]);
    // what each is refused with: no proof never leaves claw-auth, every other one is the data plane's refusal
    const proofs: Record<string, [Record<string, string>, string]> = {
      none: [NO_LIST, "admin-passkey-required"],
      "not a proof": [{ "x-claw-org-tokens-passkey": "bm90LWEtcHJvb2Y" }, "admin-passkey-required"],
      "in the header of an action": [{ ...NO_LIST, ...header(plane.dp!.passkey("admin", LIST, "org-1")) }, "admin-passkey-required"],
      "used before": [listHeader(used), "challenge-unknown"],
      "for copying a token": [listHeader(plane.dp!.passkey("admin", COPY, ORGS[0]!)), "challenge-wrong-action"],
      "for copying, on the org": [listHeader(plane.dp!.passkey("admin", COPY, "org-1")), "challenge-wrong-action"],
      "for rejecting a request": [listHeader(plane.dp!.passkey("admin", REJECT, "org-1")), "challenge-wrong-action"],
      "for another Claw org's list": [listHeader(plane.dp!.passkey("admin", LIST, "org-2")), "challenge-wrong-action"],
      "made in another Claw org": [listHeader(plane.dp!.passkey("admin", LIST, "org-1", "org-2")), "challenge-not-yours"],
      "another admin's": [listHeader(plane.dp!.passkey("other-admin", LIST, "org-1")), "challenge-not-yours"],
    };
    for (const [what, [headers, reason]] of Object.entries(proofs)) {
      plane.calls.length = 0;
      const res = await tokensOf("admin", headers);
      expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
      expect(listReads(), what).toBe(reason === "admin-passkey-required" ? 0 : 1);
      for (const org of ORGS) expect(res.text, what).not.toContain(org);
    }
    // the right one, from somebody who is no admin of the org on the data plane's own list
    plane.dp!.state.orgAdmins = { "org-1": ["other-admin"] };
    const notOne = await tokensOf("admin", listHeader(plane.dp!.passkey("admin", LIST, "org-1")));
    expect([notOne.status, notOne.json().code]).toEqual([403, "not-an-org-admin"]);
    expect(ORGS.some((org) => notOne.text.includes(org))).toBe(false);
  });

  it("asks the passkey for the org's git token list on every route that reads it, reads it once there, and nothing changes without it", async () => {
    const urls = fixtures.testSettings().repos.map((repo) => repo.url);
    const state = () => JSON.stringify([queue.rows, queue.audits, [...plane.dp!.profiles], [...plane.dp!.orgTokens], [...plane.dp!.asks], [...plane.dp!.pendingTokens]]);
    const needed = (res: Awaited<ReturnType<typeof call>>, what: string) => expect([res.status, res.json().code, listReads()], what).toEqual([403, "admin-passkey-required", 0]);
    const once = (res: Awaited<ReturnType<typeof call>>, what: string) => expect([res.status, listReads()], `${what}: ${res.text}`).toEqual([200, 1]);
    const before = state();
    const { approval } = await prepare();
    const form = fixtures.testSettings();
    const tries: Record<string, (list: Record<string, string>) => Promise<Awaited<ReturnType<typeof call>>>> = {
      "which orgs need a token": (list) => call("POST", "/orgs", "asker", list, { repos: urls }),
      "a request with git orgs": async (list) => call("POST", "/", "asker", list, { fields: { ...form, name: "acme-api" }, requestId: ID, ask: await ask(ID, { ...form, name: "acme-api" }) }),
      "a new token for an org": (list) => call("POST", "/org-tokens/replace", "asker", list, { org: ORGS[0], requestId: randomUUID(), ...token("new") }),
      "the approval": (list) => call("POST", "/req-1/approve", "admin", { ...header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), ...list }, {}),
    };
    for (const [what, attempt] of Object.entries(tries)) {
      plane.calls.length = 0;
      needed(await attempt(NO_LIST), what);
      for (const acting of ["/v1/sandbox-env/ask", "/v1/sandbox-env/org-token", "/v1/sandbox-env/approve"]) expect(plane.calls, what).not.toContain(acting);
      expect(state(), what).toBe(before);
    }
    for (const [what, attempt] of Object.entries(tries)) {
      plane.calls.length = 0;
      once(await attempt(listHeader(plane.dp!.passkey(what === "the approval" ? "admin" : "asker", LIST, "org-1"))), what);
    }
    expect(plane.dp!.profiles.has("org-1:acme-web")).toBe(true);
  });

  it("prepares an approval with no list and no passkey for it; the approval reads the list, and checks every org again before anything is written", async () => {
    plane.calls.length = 0;
    const first = await call("POST", "/req-1/approval", "admin", NO_LIST, {});
    expect([first.status, listReads()]).toEqual([200, 0]);
    const { approval } = first.json().data as unknown as { approval: Approval };
    expect(approval.settings.requestId).toBe("req-1");
    // an org loses its token after the first step: the approval reads the list again and refuses it, with nothing written
    const before = JSON.stringify([queue.rows, queue.audits, [...plane.dp!.profiles]]);
    plane.dp!.orgTokens.delete(`org-1:${ORGS[0]}`);
    const approved = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
    expect([approved.status, approved.json().error, listReads()]).toEqual([409, expect.stringContaining(`${ORGS[0]}: your organization has no git token for this org`), 1]);
    expect(JSON.stringify([queue.rows, queue.audits, [...plane.dp!.profiles]])).toBe(before);
    expect(plane.calls).not.toContain("/v1/sandbox-env/approve");
  });

  it("the stand-in data plane, as the data plane's take_challenge: a challenge that is not a string is a bad request, never an unknown one", async () => {
    const actor = { org: "org-1", user: "admin" };
    for (const passkey of [{ challenge: null }, { challenge: {} }, { challenge: 7 }, {}, "TEST-ONLY-plain-string", null]) {
      const answer = await plane.dp!.handle(LIST_PATH, { actor, passkey }, "TEST-ONLY-scope-token:admin");
      expect(answer, JSON.stringify(passkey)).toEqual({ status: 400, body: { error: "challenge must be a string" } });
    }
    // a string that was never given is unknown, as before
    const unknown = await plane.dp!.handle(LIST_PATH, { actor, passkey: { challenge: "TEST-ONLY-never-given" } }, "TEST-ONLY-scope-token:admin");
    expect(unknown).toEqual({ status: 403, body: { error: "challenge-unknown" } });
  });

  it("shows a request's git orgs as unknown until the admin confirms with the passkey for the list, and reads none for a rejection", async () => {
    plane.calls.length = 0;
    const unread = await call("GET", "/req-1", "admin", NO_LIST);
    expect(unread.json().data).toMatchObject({ orgTokensUnread: true, orgs: ORGS.map((org) => ({ org, state: "unknown" })), preview: { ok: true } });
    expect(listReads()).toBe(0);
    const read = await call("GET", "/req-1", "admin", listHeader(plane.dp!.passkey("admin", LIST, "org-1")));
    expect(read.json().data).toMatchObject({ orgTokensUnread: false, orgs: ORGS.map((org) => ({ org, state: "has-token" })) });
    expect(listReads()).toBe(1);
    // one that the data plane refuses is said so: never shown as if the list were read
    const refused = await call("GET", "/req-1", "admin", listHeader(plane.dp!.passkey("admin", COPY, "org-1")));
    expect([refused.status, refused.json().code]).toEqual([403, "challenge-wrong-action"]);
    plane.calls.length = 0;
    expect((await call("POST", "/req-1/reject", "admin", { ...NO_LIST, ...header(plane.dp!.passkey("admin", REJECT, "req-1")) }, {})).status).toBe(200);
    expect(listReads()).toBe(0);
  });

  it("acts on nothing when the data plane can't be reached", async () => {
    const { approval } = await prepare();
    const proof = header(plane.dp!.passkey("admin", APPROVE, targetOf(approval)));
    plane.dp!.state.unreachable = true;
    expect((await call("POST", "/req-1/approve", "admin", proof, {})).status).toBe(502);
    expect((await call("GET", "/req-1/files", "admin", header(plane.dp!.passkey("admin", DOWNLOAD, "req-1")))).status).toBeGreaterThanOrEqual(400);
    expect([plane.dp!.profiles.size, queue.rows.length, queue.audits.length]).toEqual([0, 1, 0]);
  });

  it("takes an environment off the queue when its approval was cut short after the vault had it, without a second passkey", async () => {
    const { approval } = await prepare();
    plane.dp!.state.loseAnswer = true;
    const cut = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
    expect([cut.status, plane.dp!.profiles.has("org-1:acme-web"), queue.rows.length]).toEqual([502, true, 1]);
    expect((await call("GET", "/req-1", "admin")).json().data).toMatchObject({ status: "pending", alreadyApproved: true });
    expect((await reject("req-1")).status).toBe(409);
    // the person who asked can't finish it either
    expect((await call("POST", "/req-1/approval", "asker", {}, {})).status).toBe(403);
    const finished = await call("POST", "/req-1/approval", "other-admin", {}, {});
    expect([finished.status, finished.json().data]).toMatchObject([200, { approved: { id: "req-1", status: "approved" } }]);
    // the audit entry names the admin whose passkey approved it
    expect([queue.rows, queue.audits.map((entry) => [entry.eventType, entry.actorUserId])]).toEqual([[], [["SANDBOX_ENVIRONMENT_APPROVED", "admin"]]]);
  });

  it("drops what the data plane still keeps for a request whose approval stopped after the vault took it, once another admin finishes it with the passkey for that approval", async () => {
    // the request brings the first token of one org: its box waits at the data plane with the ask
    plane.dp!.orgTokens.delete(`org-1:${ORGS[1]!}`);
    Object.assign(queue.rows[0]!, { fields: { ...fixtures.testSettings(), orgTokens: { [ORGS[1]!]: hashOf("new") } } });
    await signed();
    plane.dp!.pendingTokens.set(`org-1:acme-web:req-1:${ORGS[1]!}`, { box: box("new"), by: "asker" });
    const kept = () => [[...plane.dp!.asks.keys()], [...plane.dp!.pendingTokens.keys()]];
    const { approval } = await prepare();
    plane.dp!.state.stopBeforeDrop = true;
    const cut = await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {});
    expect([cut.status, plane.dp!.profiles.has("org-1:acme-web"), queue.rows.length, kept()]).toEqual([502, true, 1, [["org-1:acme-web:req-1"], [`org-1:acme-web:req-1:${ORGS[1]!}`]]]);
    // what they were given, with their passkey for it: the data plane answers it from the vault's row
    const finished = await call("POST", "/req-1/approve", "other-admin", header(plane.dp!.passkey("other-admin", APPROVE, targetOf(approval))), {});
    expect([finished.status, finished.json().data["status"]]).toEqual([200, "approved"]);
    expect([queue.rows, kept(), plane.dp!.profiles.size]).toEqual([[], [[], []], 1]);
    // the entry names the admin whose passkey approved it
    expect(queue.audits.map((entry) => [entry.eventType, entry.actorUserId])).toEqual([["SANDBOX_ENVIRONMENT_APPROVED", "admin"]]);
  });

  describe("a change of an existing profile", () => {
    const profile = {
      slug: "team-web",
      name: "Team web",
      description: "",
      repoUrl: "https://github.com/acme-org/web.git",
      defaultBranch: "main",
      workDir: "/workspace/web",
      template: "team-web-workspace-template",
      steps: [{ type: "run", label: "install", cmd: "npm ci" }],
    };
    const stored = () => plane.dp!.profiles.get("org-1:team-web")!;
    type Form = { baseHash: string; stored: Record<string, unknown>; config: Record<string, unknown>; repos: Array<Record<string, unknown>> | null; waitingRequestId: string | null };
    const open = async () => (await call("GET", "/profiles/team-web", "asker")).json().data as unknown as Form;
    /** A change as the person's browser sends it: made on the profile as it was opened, and signed. */
    const bodyOf = async (key: string, form: Form, changes: Record<string, unknown>, more: { orgTokens?: Array<{ org: string; box: string }> } & Record<string, unknown> = {}) => {
      const tokens = Object.fromEntries((more.orgTokens ?? []).map((sent) => [sent.org, createHash("sha256").update(sent.box).digest("hex")]));
      const hash = await profileEditAskHash({ key, baseHash: form.baseHash, config: editedConfig(form.stored, changes), orgTokens: tokens });
      return { baseHash: form.baseHash, changes, requestId: randomUUID(), ask: { hash, deviceSignature: "TEST-ONLY-signature" }, ...more };
    };
    const send = async (changes: Record<string, unknown>, more: Parameters<typeof bodyOf>[3] = {}) => call("POST", "/profiles/team-web/edits", "asker", {}, await bodyOf("team-web", await open(), changes, more));
    const prepareEdit = async (id: string) => ((await call("POST", `/${id}/approval`, "admin", {}, {})).json().data as unknown as { edit: Edit }).edit;
    const editProof = async (id: string, edit: Edit, admin = "admin") => header(plane.dp!.passkey(admin, EDIT, await sandboxProfileEditTarget(id, edit)));

    beforeEach(() => {
      queue.rows = [];
      plane.dp!.addProfile(standInEnvironment("team-web", profile, { workspaceId: "ws_1" }));
    });

    it("is made only by another admin's passkey for exactly this change", async () => {
      const form = await open();
      expect(form).toEqual({
        key: "team-web",
        baseHash: await sandboxProfileConfigHash(profile),
        stored: profile,
        config: profile,
        // what its sandboxes get of each repository: here the stand-in vault's settings, read and write, claw/*
        repos: [{ repo: "github.com/acme-org/web", url: profile.repoUrl, branch: "main", folder: "web", access: "rw", from: "approved" }],
        waitingRequestId: null,
      });
      const sent = await send({ name: "Team", idleTimeoutMs: 60_000, steps: [...profile.steps, { type: "services", cmd: "pg_ctl start", healthCheck: { cmd: "pg_isready", successCondition: "all-up", intervalMs: 500, timeoutMs: 5000 } }] });
      expect([sent.status, sent.json().data["kind"], sent.json().data["name"], sent.json().data["status"]]).toEqual([200, "profile-edit", "team-web", "pending"]);
      const id = sent.json().data["id"] as string;
      expect([stored().config, (await open()).waitingRequestId]).toEqual([profile, id]);
      // one at a time
      expect((await send({ name: "Other" })).status).toBe(409);

      const detail = (await call("GET", `/${id}`, "admin")).json().data as unknown as { edit: { proposal: Edit; before: unknown; problems: string[] }; alreadyApproved: boolean; warnings: unknown };
      expect(detail).toMatchObject({ alreadyApproved: false, edit: { before: profile, workspaceId: "ws_1", problems: [] } });
      const edit = await prepareEdit(id);
      expect(edit).toEqual(detail.edit.proposal);
      // every change of it is one the dashboard lets through
      expect(profileChanges(profile, edit.config).map((change) => [change.field, isAllowedChange(change)])).toEqual([["idleTimeoutMs", true], ["name", true], ["steps", true]]);
      expect(edit).toMatchObject({ key: "team-web", baseHash: form.baseHash, requestedBy: "asker", config: { name: "Team", idleTimeoutMs: 60_000, repoUrl: profile.repoUrl, template: profile.template } });

      const refused: Record<string, [string, Record<string, string>, string]> = {
        none: ["admin", {}, "admin-passkey-required"],
        "for an approval": ["admin", header(plane.dp!.passkey("admin", APPROVE, await sandboxProfileEditTarget(id, edit))), "challenge-wrong-action"],
        "for another request": ["admin", await editProof("req-9", edit), "challenge-wrong-action"],
        "for another config": ["admin", await editProof(id, { ...edit, config: { ...edit.config, name: "Seen" } }), "challenge-wrong-action"],
        "for another requester": ["admin", await editProof(id, { ...edit, requestedBy: "someone-else" }), "challenge-wrong-action"],
        "another admin's": ["admin", await editProof(id, edit, "other-admin"), "challenge-not-yours"],
        "the asker's own": ["asker", await editProof(id, edit, "asker"), "self-approval"],
      };
      for (const [what, [user, headers, reason]] of Object.entries(refused)) {
        const res = await call("POST", `/${id}/approve`, user, headers, {});
        expect([res.status, res.json().code ?? res.json().error], what).toEqual([403, reason]);
        expect([stored().config, queue.rows.length, queue.audits], what).toEqual([profile, 1, []]);
      }
      expect((await call("POST", `/${id}/approval`, "asker", {}, {})).status).toBe(403);

      const done = await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {});
      expect([done.status, done.json().data["status"], done.json().data["kind"]]).toEqual([200, "approved", "profile-edit"]);
      expect(stored()).toMatchObject({ config: edit.config, updatedByUserId: "admin", workspaceId: "ws_1", enabled: true });
      expect(queue.rows).toEqual([]);
      expect(queue.audits).toMatchObject([{ eventType: "SANDBOX_PROFILE_EDITED", actorUserId: "admin", metadata: { requestedByUserId: "asker", changes: [{ field: "idleTimeoutMs", before: null, after: 60_000 }, { field: "name", before: "Team web", after: "Team" }, { field: "steps" }] } }]);
    });

    it("is asked for only by a member of the profile's workspace, and approved only while they are one", async () => {
      const kept = () => [...plane.dp!.asks.keys()].filter((key) => key.startsWith("org-1:team-web:"));
      const outsider = await call("POST", "/profiles/team-web/edits", "outside-admin", {}, await bodyOf("team-web", await open(), { name: "Team" }));
      expect([outsider.status, outsider.json().error]).toEqual([400, "you are not a member of this profile's workspace, so you can't ask for a change of it"]);
      expect([queue.rows, kept(), stored().config]).toEqual([[], [], profile]);
      // a member's change waits, and they leave the workspace before it is approved
      const id = (await send({ name: "Team" })).json().data["id"] as string;
      const edit = await prepareEdit(id);
      const problems = async () => ((await call("GET", `/${id}`, "admin")).json().data as unknown as { edit: { problems: string[] } }).edit.problems;
      expect(await problems()).toEqual([]);
      queue.members.delete("ws_1/asker");
      plane.calls.length = 0;
      const left = "The person who asked for this is not a member of its workspace now, so it can't be approved. Nothing was changed. You can still reject it.";
      // the screen draws it in red with what else stops the approval
      expect(await problems()).toEqual(["The person who asked for this is not a member of its workspace now. You can still reject it."]);
      const prepared = await call("POST", `/${id}/approval`, "admin", {}, {});
      const approved = await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {});
      expect([prepared.status, prepared.json().error, approved.status, approved.json().error]).toEqual([400, left, 400, left]);
      expect([stored().config, queue.rows.length, queue.audits, plane.calls.includes("/v1/sandbox-env/profile-edit")]).toEqual([profile, 1, [], false]);
      // back in it: approved as it was asked
      queue.members.add("ws_1/asker");
      expect(await problems()).toEqual([]);
      expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(200);
      expect([stored().config, queue.rows]).toEqual([edit.config, []]);
    });

    it("brings an install step for any repository of an environment approved with no pre-built disk, and asks GitHub nothing", async () => {
      const steps = [...profile.steps, { type: "install", packages: ["."] }];
      github.asked = [];
      // its record of the request has no prebuildDisk: no disk, so the sandbox installs after its clone
      const sent = await send({ steps });
      expect([sent.status, sent.json().data["kind"], github.asked]).toEqual([200, "profile-edit", []]);
    });

    it("brings no install step for a repository off the disk: refused when it is sent, in red and refused at approval, 503 while GitHub says nothing", async () => {
      // approved with a pre-built disk: its record of the request says so
      const withDisk = { ...profile, approvedRequest: { fields: { prebuildDisk: true, diskSize: "60Gi" }, files: [{ path: "team-web/note.txt", sha256: "ab".repeat(32), bytes: 10 }] } };
      plane.dp!.addProfile(standInEnvironment("team-web", withDisk, { workspaceId: "ws_1" }));
      const install = { type: "install", packages: ["."] };
      const steps = [...profile.steps, install];
      // the profile's one repository is not public on GitHub, so no builder put it on the disk
      const offDisk =
        "steps.1: installs packages in web, which is not on the disk (GitHub does not show it to somebody who is not signed in: it is private, or there is no repository of that name). Packages are installed only for a repository on the disk; remove this step";
      github.asked = [];
      // a person who is no member of the workspace is refused before GitHub is asked
      const outsider = await call("POST", "/profiles/team-web/edits", "outside-admin", {}, await bodyOf("team-web", await open(), { steps }));
      expect([outsider.status, github.asked]).toEqual([400, []]);
      const refused = await send({ steps });
      expect([refused.status, refused.json().error]).toEqual([400, offDisk]);
      expect(github.asked).toEqual([{ url: "https://api.github.com/repos/acme-org/web", login: false }]);
      github.silent = true;
      try {
        const unanswered = await send({ steps });
        expect([unanswered.status, unanswered.json().error]).toEqual([503, "GitHub did not say whether github.com/acme-org/web is public, so this can't be checked yet; try again in a few minutes"]);
      } finally {
        github.silent = false;
      }
      expect([queue.rows, stored().config]).toEqual([[], withDisk]);
      // a change that brings no install step asks GitHub nothing
      github.asked = [];
      const named = await send({ name: "Team" });
      expect([named.status, github.asked]).toEqual([200, []]);
      // rejected with the admin's passkey, as every rejection is
      expect((await reject(named.json().data["id"] as string)).status).toBe(200);
      // public on GitHub, so on the disk: sent; then GitHub says it is not, and the approval screen and the approval say so
      github.public.add("acme-org/web");
      const { id, edit } = await (async () => {
        try {
          const sent = await send({ steps });
          expect(sent.status).toBe(200);
          const sentId = sent.json().data["id"] as string;
          return { id: sentId, edit: await prepareEdit(sentId) };
        } finally {
          github.public.delete("acme-org/web");
        }
      })();
      const detail = (await call("GET", `/${id}`, "admin")).json().data as unknown as { edit: { problems: string[] } };
      expect(detail.edit.problems).toEqual([offDisk]);
      plane.calls.length = 0;
      const prepared = await call("POST", `/${id}/approval`, "admin", {}, {});
      const approved = await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {});
      expect([prepared.status, prepared.json().error, approved.status, approved.json().error]).toEqual([400, offDisk, 400, offDisk]);
      expect([stored().config, queue.rows.length, plane.calls.includes("/v1/sandbox-env/profile-edit")]).toEqual([withDisk, 1, false]);
    });

    it("is asked for only while the profile's workspace is one of the org's: refused as for a new environment, member or not, before anything is kept", async () => {
      const kept = () => [...plane.dp!.asks.keys()].filter((key) => key.startsWith("org-1:team-web:"));
      const form = await open();
      plane.calls.length = 0;
      workspaceOrgs["ws_1"] = "org-2";
      try {
        for (const person of ["asker", "outside-admin"]) {
          const sent = await call("POST", "/profiles/team-web/edits", person, {}, await bodyOf("team-web", form, { name: "Team" }));
          expect([sent.status, sent.json().error], person).toEqual([400, "workspaceId: not a workspace of your organization"]);
        }
        expect([queue.rows, kept(), stored().config, plane.calls.filter((path) => path === "/v1/sandbox-env/ask" || path === "/v1/sandbox-env/org-token")]).toEqual([[], [], profile, []]);
      } finally {
        workspaceOrgs["ws_1"] = "org-1";
      }
      // back in the org: the asker's change waits
      expect((await call("POST", "/profiles/team-web/edits", "asker", {}, await bodyOf("team-web", form, { name: "Team" }))).status).toBe(200);
    });

    it("is approved only while the profile's workspace is one of the org's, as a new environment is", async () => {
      const id = (await send({ name: "Team" })).json().data["id"] as string;
      const edit = await prepareEdit(id);
      const problems = async () => ((await call("GET", `/${id}`, "admin")).json().data as unknown as { edit: { problems: string[] } }).edit.problems;
      expect(await problems()).toEqual([]);
      plane.calls.length = 0;
      workspaceOrgs["ws_1"] = "org-2";
      try {
        // the screen draws it in red
        expect(await problems()).toEqual(["This request's workspace is not one of your organization's now, so it can't be approved. You can still reject it."]);
        const prepared = await call("POST", `/${id}/approval`, "admin", {}, {});
        const approved = await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {});
        expect([prepared.status, prepared.json().error, approved.status, approved.json().error]).toEqual([400, "workspaceId: not a workspace of your organization", 400, "workspaceId: not a workspace of your organization"]);
        expect([stored().config, queue.rows.length, queue.audits, plane.calls.includes("/v1/sandbox-env/profile-edit")]).toEqual([profile, 1, [], false]);
      } finally {
        workspaceOrgs["ws_1"] = "org-1";
      }
      // back in the org: approved as it was asked
      expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(200);
      expect([stored().config, queue.rows]).toEqual([edit.config, []]);
    });

    it("refuses everything that needs a new environment, by name, and saves nothing", async () => {
      for (const [field, value] of Object.entries({ repoUrl: "https://github.com/acme-org/x.git", template: "other-template", defaultBranch: "dev", workDir: "/workspace/x", ports: { web: 1 }, auxRepos: [], enabled: false, approvedRequest: {}, slug: "x", workspaceId: "ws_2" })) {
        const res = await send({ name: "Team", [field]: value });
        expect([res.status, res.json().code], field).toEqual([400, "needs-new-environment"]);
        expect(res.json().error, field).toContain(`"${field}" can't be changed on an existing profile; ask for a new environment instead`);
      }
      expect((await send({})).json().error).toContain("changes nothing");
      expect((await send({ name: "Team web" })).json().error).toContain("changes nothing");
      // a key in the clear is refused, never read
      expect((await send({ name: "Team" }, { token: "x" })).json().error).toContain("not part of a request");
      expect([queue.rows, stored().config]).toEqual([[], profile]);
    });

    it("never starts from a profile that changed, and never approves over one", async () => {
      const form = await open();
      stored().config = { ...profile, description: "changed by somebody" };
      const late = await call("POST", "/profiles/team-web/edits", "asker", {}, await bodyOf("team-web", form, { name: "Team" }));
      expect([late.status, late.json().code]).toEqual([409, "profile-changed"]);
      const id = (await send({ name: "Team" })).json().data["id"] as string;
      const edit = await prepareEdit(id);
      stored().config = { ...profile, description: "changed again" };
      expect((await call("GET", `/${id}`, "admin")).json().data).toMatchObject({ edit: { problems: [expect.stringContaining("ask again")] } });
      expect((await call("POST", `/${id}/approval`, "admin", {}, {})).status).toBe(409);
      expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(409);
      expect([queue.rows.length, (stored().config as { name: string }).name]).toEqual([1, "Team web"]);
      expect((await reject(id)).status).toBe(200);
      expect([queue.rows, queue.audits.map((entry) => entry.eventType)]).toEqual([[], ["SANDBOX_ENVIRONMENT_REJECTED"]]);
    });

    it("adds a repository after the ones there are, with the first token of its org, which waits for the approval", async () => {
      const org = "github.com/new-org";
      const add = { addRepos: [{ url: "https://github.com/new-org/lib.git", branch: "main", access: "rw" as const }] };
      const choices = await call("POST", "/orgs", "asker", {}, { repos: [add.addRepos[0]!.url], forEdit: true });
      expect(choices.json().data).toMatchObject({ orgs: [{ org, state: "missing" }], refused: [] });
      expect((await send(add)).json().error).toContain(`${org}: your organization has no git token for this org yet`);
      expect((await send({ name: "Team" }, { requestId: ID, orgTokens: [{ org, ...token("first") }] })).json().error).toContain("no token is needed for this org");
      const withToken = { requestId: ID, orgTokens: [{ org, ...token("first") }] };
      expect((await send(add, withToken)).status).toBe(200);
      expect([...plane.dp!.pendingTokens.keys()]).toEqual([`org-1:team-web:${ID}:${org}`]);
      // a rejection drops it, without reading the org's list of git tokens
      plane.calls.length = 0;
      expect((await call("POST", `/${ID}/reject`, "admin", { ...NO_LIST, ...header(plane.dp!.passkey("admin", REJECT, ID)) }, {})).status).toBe(200);
      expect(listReads()).toBe(0);
      expect([plane.dp!.pendingTokens.size, plane.dp!.orgTokens.has(`org-1:${org}`)]).toEqual([0, false]);

      expect((await send(add, withToken)).status).toBe(200);
      // a saved token for an org no added repository is in: shown, and never approved
      const fields = queue.rows[0]!.fields as { orgTokens: Record<string, string> };
      queue.rows[0]!.fields = { ...fields, orgTokens: { ...fields.orgTokens, "github.com/other-org": hashOf("second") } };
      const unneeded = "github.com/other-org: a token came for this org, but no added repository is in it";
      expect((await call("GET", `/${ID}`, "admin")).json().data).toMatchObject({ edit: { problems: [unneeded] } });
      const refused = await call("POST", `/${ID}/approval`, "admin", {}, {});
      expect([refused.status, refused.json().error]).toEqual([409, unneeded]);
      queue.rows[0]!.fields = fields;
      expect((await call("GET", `/${ID}`, "admin")).json().data).toMatchObject({ orgs: [{ org, state: "new-token" }], warnings: { isNew: { orgs: [org] } }, edit: { problems: [] } });
      const edit = await prepareEdit(ID);
      expect([edit.orgTokens, edit.config["auxRepos"]]).toEqual([{ [org]: hashOf("first") }, [{ name: "lib", url: "https://github.com/new-org/lib.git", defaultBranch: "main", workDir: "/workspace/lib", access: "rw" }]]);
      const { orgTokens: _org, ...unseen } = edit;
      expect((await call("POST", `/${ID}/approve`, "admin", await editProof(ID, unseen), {})).json().code).toBe("challenge-wrong-action");
      expect((await call("POST", `/${ID}/approve`, "admin", await editProof(ID, edit), {})).status).toBe(200);
      expect(plane.dp!.orgTokens.get(`org-1:${org}`)).toMatchObject({ box: box("first"), version: 1, requestedBy: "asker", approvedBy: "admin" });
      expect(stored().config).toEqual(edit.config);
    });

    describe("that adds a repository of a git org, without the passkey for the org's list of git tokens", () => {
      // acme-org has a token: which orgs have one is read from the list, and only with the passkey for it
      const add = { addRepos: [{ url: "https://github.com/acme-org/lib.git", branch: "main", access: "r" as const }] };
      const kept = () => [...plane.dp!.asks.keys()].filter((key) => key.startsWith("org-1:team-web:"));

      it("is refused when it is sent, and nothing is kept or saved", async () => {
        plane.calls.length = 0;
        const res = await call("POST", "/profiles/team-web/edits", "asker", NO_LIST, await bodyOf("team-web", await open(), add));
        expect([res.status, res.json().code, listReads()]).toEqual([403, "admin-passkey-required", 0]);
        expect([queue.rows, kept(), stored().config]).toEqual([[], [], profile]);
        expect(plane.calls).not.toContain("/v1/sandbox-env/ask");
      });

      it("shows its detail with each git org unknown, and says the list was not read", async () => {
        const id = (await send(add)).json().data["id"] as string;
        plane.calls.length = 0;
        const unread = await call("GET", `/${id}`, "admin", NO_LIST);
        expect([unread.status, listReads()]).toEqual([200, 0]);
        expect(unread.json().data).toMatchObject({ orgTokensUnread: true, orgs: [{ org: "github.com/acme-org", state: "unknown" }] });
        const read = await call("GET", `/${id}`, "admin");
        expect(read.json().data).toMatchObject({ orgTokensUnread: false, orgs: [{ org: "github.com/acme-org", state: "has-token" }] });
      });

      it("is not approved, and nothing changes; with the passkey for the list it is", async () => {
        const id = (await send(add)).json().data["id"] as string;
        const edit = await prepareEdit(id);
        plane.calls.length = 0;
        const refused = await call("POST", `/${id}/approve`, "admin", { ...NO_LIST, ...(await editProof(id, edit)) }, {});
        expect([refused.status, refused.json().code, listReads()]).toEqual([403, "admin-passkey-required", 0]);
        expect([stored().config, queue.rows.length, queue.audits, plane.calls.includes("/v1/sandbox-env/profile-edit")]).toEqual([profile, 1, [], false]);
        expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(200);
        expect(stored().config).toEqual(edit.config);
      });
    });

    it("switches a repository's access and names its branches, each by another admin's passkey; a list the gateway never takes is refused by name", async () => {
      const WEB = "github.com/acme-org/web";
      const refusals: Array<[unknown, string]> = [
        [{ access: "rw", push: ["*"] }, `repoAccess.${WEB}.push.0: must be`],
        [{ access: "rw", push: ["main"] }, `repoAccess.${WEB}.push.0: must be`],
        [{ access: "rw", push: ["master"] }, `repoAccess.${WEB}.push.0: must be`],
        [{ access: "rw", push: ["release*"] }, `repoAccess.${WEB}.push.0: must be`],
        [{ access: "rw", push: ["dev", "Release-2"] }, `repoAccess.${WEB}.push.1: must be`],
        [{ access: "rw", push: ["refs/tags/v1"] }, `repoAccess.${WEB}.push.0: must be`],
        [{ access: "rw", push: Array.from({ length: 33 }, (_, i) => `team/${i}`) }, `repoAccess.${WEB}.push: at most 32 branches`],
        [{ access: "r", push: ["dev"] }, `repoAccess.${WEB}.push: a read-only repository is never pushed to`],
      ];
      for (const [set, reason] of refusals) {
        const res = await send({ repoAccess: [{ repo: WEB, ...(set as object) }] });
        expect([res.status, res.json().error], reason).toEqual([400, expect.stringContaining(reason)]);
      }
      expect([queue.rows, stored().config]).toEqual([[], profile]);
      const approveIt = async (changes: Record<string, unknown>) => {
        const sent = await send(changes);
        expect(sent.status, sent.text).toBe(200);
        const id = sent.json().data["id"] as string;
        const edit = await prepareEdit(id);
        expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(200);
        expect(stored().config).toEqual(edit.config);
        return (await open()).repos![0];
      };
      // read and write to read only: no list stays
      expect(await approveIt({ repoAccess: [{ repo: WEB, access: "r" }] })).toMatchObject({ repo: WEB, access: "r", from: "changed" });
      expect(stored().config).toMatchObject({ repoAccess: { [WEB]: { access: "r" } } });
      // back to read and write, with branches in place of claw/*
      expect(await approveIt({ repoAccess: [{ repo: WEB, access: "rw", push: ["claw/*", "dev"] }] })).toMatchObject({ repo: WEB, access: "rw", push: ["claw/*", "dev"], from: "changed" });
      // a list written into the queue's row afterwards is refused at approval too
      const sent = await send({ repoAccess: [{ repo: WEB, access: "rw", push: ["dev"] }] });
      const id = sent.json().data["id"] as string;
      const saved = queue.rows[0]!.fields as { editProfile: { baseHash: string; config: Record<string, unknown> } };
      queue.rows[0]!.fields = { editProfile: { ...saved.editProfile, config: { ...saved.editProfile.config, repoAccess: { [WEB]: { access: "rw", push: ["main"] } } } } };
      expect((await call("GET", `/${id}`, "admin")).json().data).toMatchObject({ edit: { problems: [expect.stringContaining(`repoAccess.${WEB}.push.0: must be`)] } });
      expect((await call("POST", `/${id}/approval`, "admin", {}, {})).status).toBeGreaterThanOrEqual(400);
      expect((stored().config as { repoAccess: unknown }).repoAccess).toEqual({ [WEB]: { access: "rw", push: ["claw/*", "dev"] } });
    });

    it("finishes a change whose answer was lost: never a second edit, under the name of the admin who approved it", async () => {
      const id = (await send({ name: "Team" })).json().data["id"] as string;
      const edit = await prepareEdit(id);
      plane.dp!.state.loseAnswer = true;
      expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(502);
      expect([stored().config, queue.rows.length, queue.audits]).toEqual([edit.config, 1, []]);
      expect((await call("GET", `/${id}`, "other-admin")).json().data).toMatchObject({ alreadyApproved: true });
      expect((await reject(id, "other-admin")).status).toBe(409);
      expect((await call("POST", `/${id}/approval`, "asker", {}, {})).status).toBe(403);
      plane.calls.length = 0;
      // nothing to check against the org's list of git tokens: the vault has the change
      const finished = await call("POST", `/${id}/approval`, "other-admin", NO_LIST, {});
      expect([finished.status, finished.json().data]).toMatchObject([200, { approved: { id, kind: "profile-edit", status: "approved" } }]);
      expect(plane.calls).not.toContain("/v1/sandbox-env/profile-edit");
      expect(listReads()).toBe(0);
      expect([queue.rows, queue.audits.map((entry) => [entry.eventType, entry.actorUserId])]).toEqual([[], [["SANDBOX_PROFILE_EDITED", "admin"]]]);
    });

    it("drops what the data plane still keeps for a change it stopped in after the vault took it, once another admin finishes it with the passkey for that change", async () => {
      const id = (await send({ name: "Team" })).json().data["id"] as string;
      const edit = await prepareEdit(id);
      plane.dp!.state.stopBeforeDrop = true;
      expect((await call("POST", `/${id}/approve`, "admin", await editProof(id, edit), {})).status).toBe(502);
      expect([stored().config, queue.rows.length, plane.dp!.asks.has(`org-1:team-web:${id}`)]).toEqual([edit.config, 1, true]);
      const finished = await call("POST", `/${id}/approve`, "other-admin", await editProof(id, edit, "other-admin"), {});
      expect([finished.status, finished.json().data]).toMatchObject([200, { id, kind: "profile-edit", status: "approved" }]);
      expect([queue.rows, plane.dp!.asks.has(`org-1:team-web:${id}`), stored().config]).toEqual([[], false, edit.config]);
      expect(queue.audits.map((entry) => [entry.eventType, entry.actorUserId])).toEqual([["SANDBOX_PROFILE_EDITED", "admin"]]);
    });

    it("the data plane takes no workspace with a change", async () => {
      const edit = { key: "team-web", baseHash: await sandboxProfileConfigHash(profile), config: { ...profile, name: "Team" }, requestedBy: "asker" };
      const passkey = plane.dp!.passkey("admin", EDIT, await sandboxProfileEditTarget(ID, edit));
      const answer = await plane.dp!.handle("/v1/sandbox-env/profile-edit", { actor: { org: "org-1", user: "admin" }, passkey, requestId: ID, ...edit, workspaceId: "ws_2" }, "TEST-ONLY-scope-token:admin");
      expect(answer).toEqual({ status: 400, body: { error: "unknown field `workspaceId`" } });
      expect(stored()).toMatchObject({ workspaceId: "ws_1", config: profile });
    });

    it("keeps an environment's own record in its config, unseen, through a change", async () => {
      queue.rows = [{ id: "req-1", orgId: "org-1", key: "acme-web", workspaceId: "ws_1", fields: fixtures.testSettings(), status: "pending", requestedByUserId: "asker", reviewedByUserId: null, reviewedAt: null, reviewNote: null, files: null, filesFingerprint: null, createdAt: new Date(0), updatedAt: new Date(0) }];
      await signed();
      const { approval } = await prepare();
      expect((await call("POST", "/req-1/approve", "admin", header(plane.dp!.passkey("admin", APPROVE, targetOf(approval))), {})).status).toBe(200);
      const before = plane.dp!.profiles.get("org-1:acme-web")!;
      const form = (await call("GET", "/profiles/acme-web", "asker")).json().data as unknown as Form;
      expect(form.config).not.toHaveProperty("approvedRequest");
      expect([form.baseHash, form.stored]).toEqual([await sandboxProfileConfigHash(before.config), before.config]);
      const sent = await call("POST", "/profiles/acme-web/edits", "asker", {}, await bodyOf("acme-web", form, { description: "for the web team", addRepos: [{ url: "https://github.com/acme-org/later.git", branch: "main", access: "r" }] }));
      expect(sent.status, sent.text).toBe(200);
      const envId = sent.json().data["id"] as string;
      const envEdit = await prepareEdit(envId);
      // the orgs the approver is told are those of the repositories the change adds, which is what the dashboard works out itself
      const shownOrgs = ((await call("GET", `/${envId}`, "admin")).json().data["orgs"] as Array<{ org: string }>).map((entry) => entry.org);
      const added = addedRepos((before.config as Record<string, unknown>)["auxRepos"], envEdit.config["auxRepos"])!;
      expect([shownOrgs, gatewayOrgsOf(added.map((repo) => repo.url))]).toEqual([["github.com/acme-org"], ["github.com/acme-org"]]);
      expect(envEdit.config["approvedRequest"]).toEqual((before.config as Record<string, unknown>)["approvedRequest"]);
      expect((await call("POST", `/${envId}/approve`, "admin", await editProof(envId, envEdit), {})).status).toBe(200);
      const after = plane.dp!.profiles.get("org-1:acme-web")!;
      expect([after.environment, (after.config as { description: string }).description]).toEqual([before.environment, "for the web team"]);
      // its approved request is still the same record: its files, its settings
      expect((await call("GET", "/req-1", "admin")).json().data).toMatchObject({ id: "req-1", status: "approved", kind: "environment", fields: fixtures.testSettings() });
      // and the added repository is no part of what its disk holds
      const { loadProfiles } = await import("../lib/sandbox-profile-store.js");
      const row = (await loadProfiles("org-1")).rows.find((entry) => entry.key === "acme-web")!;
      expect(JSON.stringify(row.config)).toContain("acme-org/later");
      expect(JSON.stringify(row.approvedConfig)).not.toContain("acme-org/later");
    });

    it("changes no built-in profile, on or off, and no row the vault says is broken", async () => {
      const { DEFAULT_REPO_CONFIGS } = await import("xyne-claw-shared");
      const [builtIn, config] = Object.entries(DEFAULT_REPO_CONFIGS)[0]!;
      const { environment: _environment, ...unapproved } = standInEnvironment(builtIn, profile, { workspaceId: "ws_1" });
      const row = { ...unapproved, environment: null };
      for (const over of [null, { ...row, config: {}, enabled: false, workspaceId: null }, row]) {
        if (over) plane.dp!.addProfile(over);
        expect((await call("GET", `/profiles/${builtIn}`, "asker")).json().error).toContain("changes only in code");
        const res = await call("POST", `/profiles/${builtIn}/edits`, "asker", {}, await bodyOf(builtIn, { baseHash: await sandboxProfileConfigHash(config), stored: config as unknown as Record<string, unknown> } as Form, { name: "x" }));
        expect([res.status, res.json().error]).toEqual([409, expect.stringContaining("changes only in code")]);
      }
      expect((await call("GET", "/profiles/nobody", "asker")).status).toBe(409);
      plane.dp!.addProfile({ ...row, key: "team-web" });
      expect((await call("GET", "/profiles/team-web", "asker")).json().error).toContain("can't be changed");
      expect(queue.rows).toEqual([]);
    });
  });
});
