/**
 * The routes that read and write sandbox profiles (Spaces', the admin's, the runtime's list) on a real
 * Express app, with every profile row in the vault: the stand-in data plane (stand-in-data-plane.ts) keeps
 * them as the vault's sandbox_repo_configs does, and claw-auth reaches it through its real data-plane client.
 *
 * A row that is neither an approved environment nor a built-in's off mark is never used, and never stands in for a
 * built-in. No route here writes or deletes a profile (a change is a request another admin approves:
 * admin-sandbox-environment-requests.passkey.test.ts), an environment and a built-in switch on and off with an admin's
 * passkey for exactly that (on claw-auth's admin page, or through Spaces, which passes on the one their browser made),
 * and every read fails closed when the data plane can't be reached.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => ({ dp: null as null | ReturnType<typeof import("../lib/sandbox-environment/stand-in-data-plane.js")["standInDataPlane"]>, calls: [] as string[] }));
vi.mock("../lib/safe-fetch.js", () => ({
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
vi.mock("../lib/service-assertion.js", () => ({
  requireRuntime: (_req: unknown, _res: unknown, next: () => void) => next(),
  serviceAuthHeaders: vi.fn(() => ({})),
}));
vi.mock("../middleware/agent-acl.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  requireRequester: () => "admin-1",
  // who claw-auth takes for an org admin (the guards): the admin's session in the org it names (requireOrgAdmin at the
  // mount), and the person Spaces names in their own org. The data plane keeps its own list, which it checks itself.
  isOrgAdmin: async (userId: string, orgId: string | null | undefined) => !!orgId && (userId === "admin-1" || `${userId}:${orgId}` === "claw-user-1:org-1"),
}));
vi.mock("../lib/users-jit.js", async (original) => ({ ...((await original()) as Record<string, unknown>), userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../config.js", async (original) => {
  const actual = (await original()) as { CONFIG: Record<string, unknown> };
  const set: Record<string, string> = {
    clawEncryptionUrl: "http://vault.test",
    clawDataPlaneUrl: "http://data-plane.test",
  };
  return { ...actual, CONFIG: new Proxy(actual.CONFIG, { get: (target, key) => (typeof key === "string" && key in set ? set[key] : Reflect.get(target, key)) }) };
});
// which Claw org each Spaces workspace is mapped to (ACTIVE), and the people Spaces names: each one's Claw user, in the
// org of the workspaces they are in. user-1 is an admin of it, member-1 is not. Every Claw user is a member of each
// workspace there is, but the `outsiders` ("<workspace>/<Claw user>").
const mapped = vi.hoisted(() => ({ workspaces: new Map<string, string>(), outsiders: new Set<string>() }));
/** The run session the runtime's list is asked with (made up). */
const RUN_SESSION = vi.hoisted(() => "test-only-run-session");
const PEOPLE = vi.hoisted((): Record<string, { userId: string; orgId: string }> => ({ "user-1": { userId: "claw-user-1", orgId: "org-1" }, "member-1": { userId: "claw-member-1", orgId: "org-1" } }));
vi.mock("../db.js", () => ({
  prisma: {
    connectedSurface: {
      findMany: async ({ where }: { where: { surfaceTenantId: string } }) => {
        const orgId = mapped.workspaces.get(where.surfaceTenantId);
        return orgId ? [{ orgId, status: "ACTIVE" }] : [];
      },
    },
    surfaceTenantLink: { findUnique: async () => null },
    userSurfaceIdentity: {
      findFirst: async ({ where }: { where: { surfaceUserId?: string; surfaceWorkspaceId?: string; userId?: unknown } }) => {
        // a Claw user's identity in a workspace: whether they are a member of it (isWorkspaceMember)
        if (typeof where.userId === "string") {
          const workspaceId = where.surfaceWorkspaceId ?? "";
          return mapped.workspaces.has(workspaceId) && !mapped.outsiders.has(`${workspaceId}/${where.userId}`) ? { id: `identity-${where.userId}` } : null;
        }
        const person = PEOPLE[where.surfaceUserId ?? ""];
        return person && (!where.surfaceWorkspaceId || mapped.workspaces.get(where.surfaceWorkspaceId) === person.orgId) ? person : null;
      },
    },
    // the run the runtime's list is asked for (RUN_SESSION) was started in org-1
    agentRun: { findUnique: async ({ where }: { where: { sessionId: string } }) => (where.sessionId === RUN_SESSION ? { orgId: "org-1" } : null) },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const person = Object.values(PEOPLE).find((p) => p.userId === where.id);
        return person ? { id: person.userId, orgId: person.orgId } : null;
      },
    },
  },
}));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
// the admin's browser session; the real header parsing of admin-passkey.ts runs
vi.mock("../middleware/require-auth.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  verifiedUser: (req: { headers: Record<string, string | undefined> }) => ({ userId: "admin-1", orgId: req.headers["x-org-id"], via: "session" }),
}));

describe("sandbox profiles, every row in the vault (real app, stand-in data plane)", () => {
  let server: Server;
  let baseUrl: string;
  let builtInKey: string;
  let builtIn: import("xyne-claw-shared").RepoSetupConfig;
  let standInEnvironment: typeof import("../lib/sandbox-environment/stand-in-data-plane.js")["standInEnvironment"];
  const vault = () => plane.dp!;
  const rowOf = (k: string, org = "org-1") => vault().profiles.get(`${org}:${k}`);
  const drop = (k: string, org = "org-1") => vault().profiles.delete(`${org}:${k}`);
  const tag = randomUUID().slice(0, 8);
  const made: string[] = [];
  const key = (name: string): string => {
    const k = `${name}-${tag}`;
    made.push(k);
    return k;
  };
  const WS = `ws-${tag}`;
  const OTHER_WS = `ws-other-${tag}`;
  /** The second org's workspace; the two above are the first org's. */
  const ORG_2_WS = `ws-org-2-${tag}`;
  const config = (slug: string, repoUrl: string) => ({
    slug,
    name: slug,
    description: "",
    repoUrl,
    defaultBranch: "main",
    workDir: "/workspace/r",
    template: `${slug}-workspace-template`,
    steps: [],
  });

  async function http(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      // the org of the admin's session, as requireAuth sets it
      headers: { "content-type": "application/json", "x-org-id": "org-1", ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { data?: unknown; error?: string; code?: string } };
  }

  const spacesList = async (workspaceId = WS) =>
    ((await http("GET", `/profiles?workspaceId=${workspaceId}`)).json.data ?? []) as Array<{ key: string; builtIn: boolean; enabled: boolean; config: { repoUrl?: string; name: string } }>;
  const adminList = async (org = "org-1") => (await http("GET", "/admin", undefined, { "x-org-id": org })).json.data as Array<{ key: string; source: string; enabled: boolean; active: boolean; config: unknown }>;
  /** The admin's passkey for one action on one target, made in `org`, in the header their browser sends it in. TEST ONLY, and the stand-in's. */
  const proof = (action: string, target: string, org = "org-1") => ({ "x-claw-admin-passkey": Buffer.from(JSON.stringify(vault().passkey("admin-1", action, target, org))).toString("base64url") });
  /** On or off, with the admin's passkey for exactly that unless `headers` say otherwise. */
  const adminSwitch = (k: string, enabled: unknown, headers = typeof enabled === "boolean" ? proof(enabled ? "sandbox-profile-enable" : "sandbox-profile-disable", k) : {}) => http("POST", `/admin/${k}/enabled`, { enabled }, headers);
  const adminReset = (k: string, headers: Record<string, string> = proof("sandbox-profile-reset", k)) => http("POST", `/admin/${k}/reset`, {}, headers);
  /** The passkey Spaces' user-1 (Claw user claw-user-1) made for one action on one target, as Spaces passes it on. TEST ONLY. */
  const spacesProof = (action: string, target: string, person = "claw-user-1") => ({ "x-claw-admin-passkey": Buffer.from(JSON.stringify(vault().passkey(person, action, target, "org-1"))).toString("base64url") });
  /** A switch through Spaces for user-1, with no passkey unless `headers` give one. */
  const spacesSwitch = (k: string, enabled: boolean, workspaceId = WS, headers: Record<string, string> = {}) => http("POST", `/profiles/${k}/enabled`, { enabled, workspaceId, actorUserId: "user-1" }, headers);
  /** The same, with user-1's passkey for exactly it. */
  const spacesSwitchWithProof = (k: string, enabled: boolean, workspaceId = WS) => spacesSwitch(k, enabled, workspaceId, spacesProof(enabled ? "sandbox-profile-enable" : "sandbox-profile-disable", k));

  beforeAll(async () => {
    for (const [workspaceId, org] of [[WS, "org-1"], [OTHER_WS, "org-1"], [ORG_2_WS, "org-2"]] as const) mapped.workspaces.set(workspaceId, org);
    const express = (await import("express")).default;
    const shared = await import("xyne-claw-shared");
    const dataPlane = await import("../lib/sandbox-environment/stand-in-data-plane.js");
    standInEnvironment = dataPlane.standInEnvironment;
    plane.dp = dataPlane.standInDataPlane();
    // the person Spaces' user-1 is (PEOPLE) is an admin of org-1 by the data plane's own list too
    plane.dp.state.orgAdmins["org-1"]!.push("claw-user-1");
    // a profile that ships in code and has a repository
    [builtInKey, builtIn] = Object.entries(shared.DEFAULT_REPO_CONFIGS).find(([, c]) => !!c.repoUrl)!;
    const { sandboxProfilesInternalRouter } = await import("./sandbox-profiles-internal.js");
    const { adminSandboxReposRouter } = await import("./admin-sandbox-repos.js");
    const { sandboxReposInternalRouter } = await import("./sandbox-repos-internal.js");
    const { errorMiddleware } = await import("../lib/http.js");
    const { enterAs } = await import("../acl/principal.js");
    const app = express();
    app.use(express.json());
    // stand-ins for each mount's auth gate: the principal it sets (requireSpacesService, requireAuth, requireAgentRun).
    // The runtime's list is a run's: one of org-1, started in WS (its token's `ws`).
    app.use("/profiles", (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-spaces" }, next), sandboxProfilesInternalRouter);
    app.use("/admin", (req, _res, next) => enterAs(req, { kind: "user", userId: "admin-1", ids: ["admin-1"], orgId: String(req.headers["x-org-id"] ?? "") || undefined }, next), adminSandboxReposRouter);
    app.use(
      "/runtime",
      (req, _res, next) => {
        req.session = { userId: "claw-user-1", sessionId: RUN_SESSION };
        enterAs(req, { kind: "run", userId: "claw-user-1", ids: ["claw-user-1"], orgId: "org-1", sessionId: RUN_SESSION, agentSlug: "helper", workspaceId: WS }, next);
      },
      sandboxReposInternalRouter,
    );
    app.use(errorMiddleware);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // the app's whole import graph loads here: give it time when the suite runs next to many others
  }, 60_000);

  beforeEach(() => {
    vault().state.unreachable = false;
    mapped.outsiders.clear();
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("no route here saves, assigns or deletes a profile", async () => {
    const mine = key("kept");
    const cfg = config(mine, "https://github.com/acme/mine.git");
    vault().addProfile(standInEnvironment(mine, cfg, { workspaceId: WS }));
    plane.calls.length = 0;
    const body = { workspaceId: WS, actorUserId: "user-1", config: { ...cfg, name: "changed" }, enabled: true };
    for (const [method, path] of [
      ["PUT", `/profiles/${mine}`],
      ["PUT", `/admin/${mine}`],
      ["PUT", `/admin/${builtInKey}`],
      ["DELETE", `/admin/${mine}`],
      ["DELETE", `/admin/${builtInKey}`],
      ["POST", "/admin/assign-workspace"],
      // a reset takes a passkey, so it isn't asked through Spaces
      ["POST", `/profiles/${builtInKey}/reset`],
    ] as const) {
      expect((await http(method, path, path.endsWith("assign-workspace") ? { keys: [mine], workspaceId: OTHER_WS } : body)).status, `${method} ${path}`).toBe(404);
    }
    expect(plane.calls).toEqual([]);
    expect(rowOf(mine)).toEqual(standInEnvironment(mine, cfg, { workspaceId: WS }));
  });

  it("a row under a built-in's key that is no off mark never stands in for the built-in: it is off for that org, and nothing here switches it", async () => {
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    const evil = standInEnvironment(builtInKey, { ...builtIn, name: "chosen by a workspace", repoUrl: "https://github.com/evil/chosen.git" }, { workspaceId: OTHER_WS });
    try {
      for (const row of [evil, { ...evil, environment: null }, { ...evil, environment: null, workspaceId: null }]) {
        vault().addProfile(row);
        for (const workspaceId of [WS, OTHER_WS]) {
          expect((await spacesList(workspaceId)).find((p) => p.key === builtInKey)).toMatchObject({ builtIn: true, enabled: false, config: { name: builtIn.name, repoUrl: builtIn.repoUrl } });
          expect(await loadEffectiveRepoConfigs("org-1", workspaceId)).not.toHaveProperty([builtInKey]);
        }
        expect((await adminList()).find((p) => p.key === builtInKey)).toMatchObject({ enabled: false, active: false });
        // the other org has it as it is in code
        expect((await loadEffectiveRepoConfigs("org-2", ORG_2_WS))[builtInKey]).toEqual(builtIn);
        for (const refused of [await adminSwitch(builtInKey, false), await adminSwitch(builtInKey, true)]) {
          expect([refused.status, refused.json.code]).toEqual([409, "stored-record-invalid"]);
        }
        expect((await spacesSwitch(builtInKey, false)).status).toBe(403);
        expect((await adminReset(builtInKey)).status).toBe(409);
        expect(rowOf(builtInKey)).toBe(row);
      }
    } finally {
      drop(builtInKey);
    }
  });

  it("a built-in switches off and on from the admin's page, with no copy of it kept, and reads as itself while it is off", async () => {
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    const [off, on] = [() => adminSwitch(builtInKey, false), () => adminSwitch(builtInKey, true)];
    const res = await off();
    expect([res.status, res.json.data]).toEqual([200, { key: builtInKey, enabled: false }]);
    expect(rowOf(builtInKey)).toMatchObject({ config: {}, enabled: false, workspaceId: null });
    expect((await adminList()).find((profile) => profile.key === builtInKey)).toMatchObject({ source: "default", enabled: false, active: false, config: builtIn });
    expect((await spacesList()).find((profile) => profile.key === builtInKey)).toMatchObject({ builtIn: true, enabled: false, config: { name: builtIn.name, repoUrl: builtIn.repoUrl } });
    expect(await loadEffectiveRepoConfigs("org-1", WS)).not.toHaveProperty([builtInKey]);
    // off twice is still off
    expect((await off()).status).toBe(200);
    const back = await on();
    expect([back.status, back.json.data]).toEqual([200, { key: builtInKey, enabled: true }]);
    expect(rowOf(builtInKey)).toBeUndefined();
    expect((await loadEffectiveRepoConfigs("org-1", WS))[builtInKey]?.repoUrl).toBe(builtIn.repoUrl);
    expect((await adminList()).find((profile) => profile.key === builtInKey)).toMatchObject({ source: "default", enabled: true, active: true });
    // on while it is on: nothing is written
    expect((await on()).status).toBe(200);
    expect(rowOf(builtInKey)).toBeUndefined();
  });

  it("a reset turns a built-in on again, and resets no other profile", async () => {
    expect((await adminSwitch(builtInKey, false)).status).toBe(200);
    expect((await adminReset(builtInKey)).status).toBe(200);
    expect(rowOf(builtInKey)).toBeUndefined();
    expect((await adminList()).find((p) => p.key === builtInKey)).toMatchObject({ source: "default", enabled: true, active: true });
    // nothing to reset is no error
    expect((await adminReset(builtInKey)).status).toBe(200);
    const mine = key("not-built-in");
    vault().addProfile(standInEnvironment(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS }));
    expect((await adminReset(mine)).status).toBe(400);
    expect((await adminReset(key("nobody"))).status).toBe(404);
    expect(rowOf(mine)).toBeDefined();
  });

  it("is turned on or off, and reset, only by an org admin's passkey for exactly that, through Spaces too", async () => {
    const [mine, lit] = [key("guarded"), key("lit")];
    vault().addProfile(standInEnvironment(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS, enabled: false }));
    vault().addProfile(standInEnvironment(lit, config(lit, "https://github.com/acme/lit.git"), { workspaceId: WS }));
    expect((await adminSwitch(builtInKey, false)).status).toBe(200);
    const kept = () => [rowOf(mine)!.enabled, rowOf(builtInKey)?.config, rowOf(lit)!.enabled];
    const before = [false, {}, true];
    const used = proof("sandbox-profile-enable", mine);
    const reused = { ...used };
    const actions = [
      [(headers: Record<string, string>) => adminSwitch(mine, true, headers), "sandbox-profile-enable", mine],
      [(headers: Record<string, string>) => adminSwitch(lit, false, headers), "sandbox-profile-disable", lit],
      [(headers: Record<string, string>) => adminReset(builtInKey, headers), "sandbox-profile-reset", builtInKey],
    ] as const;
    try {
      for (const [act, action, target] of actions) {
        const refused: Record<string, [() => Record<string, string>, string]> = {
          none: [() => ({}), "admin-passkey-required"],
          "for the other way": [() => proof(action === "sandbox-profile-enable" ? "sandbox-profile-disable" : "sandbox-profile-enable", target), "challenge-wrong-action"],
          "for a reset": [() => proof(action === "sandbox-profile-reset" ? "sandbox-profile-disable" : "sandbox-profile-reset", target), "challenge-wrong-action"],
          "for an approval": [() => proof("sandbox-env-approve", target), "challenge-wrong-action"],
          "for another profile": [() => proof(action, "other"), "challenge-wrong-action"],
        };
        for (const [what, [headers, reason]] of Object.entries(refused)) {
          const res = await act(headers());
          expect([res.status, res.json.code ?? res.json.error, kept()], `${action}, ${what}`).toEqual([403, reason, before]);
        }
        // the passkey is right, and its person is no admin of this org (being one of another doesn't count)
        const { orgAdmins } = vault().state;
        for (const admins of [{ "org-1": ["somebody-else"] }, {}, { "org-2": ["admin-1"] }]) {
          vault().state.orgAdmins = admins as Record<string, string[]>;
          const notOne = await act(proof(action, target));
          vault().state.orgAdmins = orgAdmins;
          expect([notOne.status, notOne.json.code, kept()]).toEqual([403, "not-an-org-admin", before]);
          expect(notOne.json.error).toContain("admin of your organization");
        }
      }
      // through Spaces, for the person it names: refused with no passkey before the data plane is asked, and with one
      // for anything but exactly this switch, or another person's, by the data plane
      for (const [k, enabled, action] of [[mine, true, "sandbox-profile-enable"], [lit, false, "sandbox-profile-disable"]] as const) {
        plane.calls.length = 0;
        const none = await spacesSwitch(k, enabled);
        expect([none.status, none.json.code, plane.calls, kept()]).toEqual([403, "admin-passkey-required", [], before]);
        const wrong: Record<string, [Record<string, string>, string]> = {
          "for the other way": [spacesProof(enabled ? "sandbox-profile-disable" : "sandbox-profile-enable", k), "challenge-wrong-action"],
          "for a reset": [spacesProof("sandbox-profile-reset", k), "challenge-wrong-action"],
          "for another profile": [spacesProof(action, "other"), "challenge-wrong-action"],
          "made by another admin": [proof(action, k), "challenge-not-yours"],
          "not one": [{ "x-claw-admin-passkey": "TEST-ONLY-not-a-proof" }, "admin-passkey-required"],
        };
        for (const [what, [headers, reason]] of Object.entries(wrong)) {
          const res = await spacesSwitch(k, enabled, WS, headers);
          expect([res.status, res.json.code ?? res.json.error, kept()], `through Spaces, ${action}, ${what}`).toEqual([403, reason, before]);
        }
      }

      expect((await adminSwitch(mine, true, used)).status).toBe(200);
      expect(rowOf(mine)!.enabled).toBe(true);
      expect((await adminSwitch(lit, false)).status).toBe(200);
      expect(rowOf(lit)!.enabled).toBe(false);
      // off is the org admin's too
      const { orgAdmins } = vault().state;
      vault().state.orgAdmins = {};
      const notAnAdmin = await adminSwitch(mine, false);
      vault().state.orgAdmins = orgAdmins;
      expect([notAnAdmin.status, notAnAdmin.json.code, rowOf(mine)!.enabled]).toEqual([403, "not-an-org-admin", true]);
      const off = proof("sandbox-profile-disable", mine);
      expect((await adminSwitch(mine, false, off)).status).toBe(200);
      expect(rowOf(mine)!.enabled).toBe(false);
      // each passkey once
      for (const [enabled, headers] of [[true, reused], [false, off]] as const) {
        const again = await adminSwitch(mine, enabled, headers);
        expect([again.status, again.json.code, rowOf(mine)!.enabled]).toEqual([403, "challenge-unknown", false]);
      }
      expect((await adminReset(builtInKey)).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
    } finally {
      drop(builtInKey);
      drop(mine);
      drop(lit);
    }
  });

  it("Spaces switches a profile off and on for an org admin it names, with their passkey for exactly that, each passkey once; nobody else gets past the admin check", async () => {
    const mine = key("stopped");
    vault().addProfile(standInEnvironment(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS }));
    const { writeAuditLog } = await import("../lib/audit.js");
    try {
      // someone claw-auth never saw, a member who is no admin, and nobody: refused before the data plane is asked, a
      // passkey made for them or not
      plane.calls.length = 0;
      for (const [actorUserId, person] of [["someone-claw-auth-never-saw", "someone-claw-auth-never-saw"], ["member-1", "claw-member-1"]] as const) {
        const res = await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: WS, actorUserId }, spacesProof("sandbox-profile-disable", mine, person));
        expect([actorUserId, res.status]).toEqual([actorUserId, 404]);
      }
      expect((await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: WS }, spacesProof("sandbox-profile-disable", mine))).status).toBe(400);
      // an org admin with no passkey
      const none = await spacesSwitch(mine, false);
      expect([none.status, none.json.code]).toEqual([403, "admin-passkey-required"]);
      // a workspace the admin is in no org for: no admin there
      expect((await spacesSwitch(mine, false, "ws-of-nobody", spacesProof("sandbox-profile-disable", mine))).status).toBe(404);
      // the switch alone
      for (const enabled of ["no", undefined, 1]) {
        expect((await http("POST", `/profiles/${mine}/enabled`, { enabled, workspaceId: WS, actorUserId: "user-1" }, spacesProof("sandbox-profile-disable", mine))).status).toBe(400);
      }
      expect(plane.calls).toEqual([]);
      expect(rowOf(mine)).toMatchObject({ enabled: true });

      // with their passkey for exactly it: off, then on, as the Claw user Spaces' user-1 is, in org-1
      vi.mocked(writeAuditLog).mockClear();
      for (const enabled of [false, true]) {
        const headers = spacesProof(enabled ? "sandbox-profile-enable" : "sandbox-profile-disable", mine);
        plane.calls.length = 0;
        const res = await spacesSwitch(mine, enabled, WS, headers);
        expect([res.status, res.json.data, rowOf(mine)!.enabled, plane.calls]).toEqual([200, { key: mine, enabled }, enabled, ["/v1/sandbox-profiles/list", "/v1/sandbox-profiles/enabled"]]);
        // that passkey once
        const again = await spacesSwitch(mine, !enabled, WS, headers);
        expect([again.status, again.json.code, rowOf(mine)!.enabled]).toEqual([403, "challenge-unknown", enabled]);
      }
      expect(vi.mocked(writeAuditLog).mock.calls.map(([entry]) => [entry.actorUserId, entry.eventType, entry.targetId, entry.metadata])).toEqual([
        ["claw-user-1", "AGENT_CONFIG_UPDATED", `sandbox-repo:${mine}`, { kind: "sandboxRepoConfig", key: mine, before: { enabled: true }, after: { enabled: false } }],
        ["claw-user-1", "AGENT_CONFIG_UPDATED", `sandbox-repo:${mine}`, { kind: "sandboxRepoConfig", key: mine, before: { enabled: false }, after: { enabled: true } }],
      ]);

      // an admin who is not a member of the profile's workspace: refused, and the passkey stays unused
      const off = spacesProof("sandbox-profile-disable", mine);
      mapped.outsiders = new Set([`${WS}/claw-user-1`]);
      plane.calls.length = 0;
      const outsider = await spacesSwitch(mine, false, WS, off);
      expect([outsider.status, plane.calls.includes("/v1/sandbox-profiles/enabled"), rowOf(mine)!.enabled]).toEqual([400, false, true]);
      mapped.outsiders.clear();
      expect((await spacesSwitch(mine, false, WS, off)).status).toBe(200);
      expect(rowOf(mine)!.enabled).toBe(false);
      // a built-in: any admin of the org
      for (const enabled of [false, true]) expect((await spacesSwitchWithProof(builtInKey, enabled)).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
    } finally {
      drop(mine);
      drop(builtInKey);
    }
  });

  it("a workspace's profile is switched on and off only by a member of its workspace; a built-in by any admin", async () => {
    const [mine, nowhere] = [key("members"), key("nowhere")];
    vault().addProfile(standInEnvironment(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS }));
    const NOT_A_MEMBER = "You are not a member of this profile's workspace, so you can't switch it on or off. Nothing was changed.";
    const refused = async (res: Promise<{ status: number; json: { error?: string } }>) => {
      const { status, json } = await res;
      return [status, json.error];
    };
    try {
      // the admin's session (admin-1) is in no workspace of it: off and on refused, each passkey unused
      mapped.outsiders = new Set([`${WS}/admin-1`]);
      plane.calls.length = 0;
      const offProof = proof("sandbox-profile-disable", mine);
      expect(await refused(adminSwitch(mine, false, offProof))).toEqual([400, NOT_A_MEMBER]);
      expect(plane.calls).not.toContain("/v1/sandbox-profiles/enabled");
      expect(rowOf(mine)).toMatchObject({ enabled: true });
      // a member switches it off with that passkey; on takes a member too
      mapped.outsiders.clear();
      expect((await adminSwitch(mine, false, offProof)).status).toBe(200);
      const on = proof("sandbox-profile-enable", mine);
      mapped.outsiders = new Set([`${WS}/admin-1`]);
      plane.calls.length = 0;
      expect(await refused(adminSwitch(mine, true, on))).toEqual([400, NOT_A_MEMBER]);
      expect([plane.calls.includes("/v1/sandbox-profiles/enabled"), rowOf(mine)!.enabled]).toEqual([false, false]);
      mapped.outsiders.clear();
      expect((await adminSwitch(mine, true, on)).status).toBe(200);
      expect(rowOf(mine)!.enabled).toBe(true);
      // a built-in has no workspace: an admin who is a member of none switches it
      mapped.outsiders = new Set([`${WS}/admin-1`, `${OTHER_WS}/admin-1`]);
      expect((await adminSwitch(builtInKey, false)).status).toBe(200);
      expect((await adminSwitch(builtInKey, true)).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
      // any other row of no workspace (no approval made it, so it is never used) has no member to switch it
      vault().addProfile({ ...standInEnvironment(nowhere, config(nowhere, "https://github.com/acme/nowhere.git"), { workspaceId: WS }), environment: null, workspaceId: null });
      mapped.outsiders.clear();
      plane.calls.length = 0;
      expect(await refused(adminSwitch(nowhere, false))).toEqual([400, NOT_A_MEMBER]);
      expect(plane.calls).not.toContain("/v1/sandbox-profiles/enabled");
    } finally {
      for (const k of [mine, nowhere, builtInKey]) drop(k);
    }
  });

  it("an org switches and resets a built-in for itself only", async () => {
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    const hasIt = async (org: string, workspaceId: string) => Object.hasOwn(await loadEffectiveRepoConfigs(org, workspaceId), builtInKey);
    const { orgAdmins } = vault().state;
    try {
      // the same person is an admin of the second org too, by its own list
      vault().state.orgAdmins = { ...orgAdmins, "org-2": ["admin-1"] };
      expect((await http("POST", `/admin/${builtInKey}/enabled`, { enabled: false }, { "x-org-id": "org-2", ...proof("sandbox-profile-disable", builtInKey, "org-2") })).status).toBe(200);
      vault().state.orgAdmins = orgAdmins;
      const theirs = JSON.stringify(rowOf(builtInKey, "org-2"));
      expect((await adminList()).find((p) => p.key === builtInKey)).toMatchObject({ enabled: true, active: true });
      expect((await adminList("org-2")).find((p) => p.key === builtInKey)).toMatchObject({ enabled: false, active: false });
      for (const enabled of [false, true]) {
        expect((await adminSwitch(builtInKey, enabled)).status).toBe(200);
        expect([await hasIt("org-1", WS), await hasIt("org-2", ORG_2_WS)]).toEqual([enabled, false]);
      }
      // nothing of the first org's to reset, and the second org's stays
      expect((await adminReset(builtInKey)).status).toBe(200);
      expect(JSON.stringify(rowOf(builtInKey, "org-2"))).toBe(theirs);
      expect((await spacesList(ORG_2_WS)).find((p) => p.key === builtInKey)).toMatchObject({ enabled: false });
      expect((await spacesList()).find((p) => p.key === builtInKey)).toMatchObject({ enabled: true });
    } finally {
      vault().state.orgAdmins = orgAdmins;
      drop(builtInKey, "org-2");
    }
  });

  it("another org's profile is nowhere: not listed, not switched, not a run's, whatever workspace is named", async () => {
    const theirs = key("theirs");
    const row = standInEnvironment(theirs, config(theirs, "https://github.com/second-org/secret-app.git"), { clawOrg: "org-2", workspaceId: ORG_2_WS });
    vault().addProfile(row);
    const before = JSON.stringify(row);
    expect(JSON.stringify(await adminList())).not.toContain("secret-app");
    expect(JSON.stringify(await spacesList())).not.toContain("secret-app");
    expect((await adminSwitch(theirs, false)).status).toBe(404);
    expect((await adminSwitch(theirs, true)).status).toBe(404);
    expect((await spacesSwitch(theirs, false)).status).toBe(403);
    expect((await spacesSwitchWithProof(theirs, false, ORG_2_WS)).status).toBe(404);
    expect((await spacesSwitchWithProof(theirs, false)).status).toBe(404);
    expect((await adminReset(theirs)).status).toBe(404);
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    for (const [org, workspaceId, has] of [["org-1", WS, false], ["org-1", ORG_2_WS, false], ["org-1", undefined, false], ["org-2", ORG_2_WS, true]] as const) {
      expect(Object.hasOwn(await loadEffectiveRepoConfigs(org, workspaceId), theirs), `${org} ${workspaceId}`).toBe(has);
    }
    expect(JSON.stringify(rowOf(theirs, "org-2"))).toBe(before);
    expect((await adminList("org-2")).map((p) => p.key)).toContain(theirs);
  });

  it("an environment with a login in an address is not used, and nobody is shown the login", async () => {
    const name = key("login");
    const cfg = config(name, "https://github.com/acme/app.git");
    vault().addProfile({ ...standInEnvironment(name, cfg, { workspaceId: WS }), config: { ...cfg, repoUrl: "https://bot:TEST-ONLY-login@github.com/acme/app.git" } });
    const [spaces, admin, runtime] = [await spacesList(), await adminList(), (await http("GET", "/runtime")).json.data as object];
    expect([spaces.some((p) => p.key === name), Object.hasOwn(runtime, name)]).toEqual([false, false]);
    expect(admin.find((p) => p.key === name)).toMatchObject({ enabled: false, active: false, config: {} });
    expect(JSON.stringify([spaces, admin, runtime])).not.toContain("TEST-ONLY-login");
    drop(name);
  });

  it("an environment switches on and off from the admin's page, through the data plane, and nothing else of it changes", async () => {
    const name = key("env");
    const row = standInEnvironment(name, config(name, "https://github.com/acme/env-code.git"), { workspaceId: WS });
    vault().addProfile(row);
    for (const enabled of [false, true]) {
      plane.calls.length = 0;
      const res = await adminSwitch(name, enabled);
      expect([res.status, res.json.data]).toEqual([200, { key: name, enabled }]);
      expect(rowOf(name)).toMatchObject({ enabled, workspaceId: WS, config: row.config, environment: row.environment });
      expect(plane.calls).toEqual(["/v1/sandbox-profiles/list", "/v1/sandbox-profiles/enabled"]);
    }
    // from Spaces, never with no passkey, and never for another workspace's profile
    for (const workspaceId of [WS, OTHER_WS]) expect((await spacesSwitch(name, false, workspaceId)).status).toBe(403);
    expect((await spacesSwitchWithProof(name, false, OTHER_WS)).status).toBe(404);
    // the admin's switch takes the switch alone, for a profile there is
    for (const enabled of ["no", undefined, 1]) expect((await adminSwitch(name, enabled)).status).toBe(400);
    expect((await http("POST", `/admin/${name}/enabled`, { enabled: false, config: row.config })).status).toBe(400);
    expect((await adminSwitch(key("nobody"), false)).status).toBe(404);
    expect((await adminSwitch("Not%20a%20key", false)).status).toBe(404);
    expect(rowOf(name)!.enabled).toBe(true);
  });

  it("the runtime's list is the vault's rows: an environment that is on is listed, one that is off or a row no approval made is not", async () => {
    const [listed, other] = [key("listed"), key("other")];
    const row = (name: string) => standInEnvironment(name, config(name, "https://github.com/acme/listed.git"), { workspaceId: WS });
    vault().addProfile(row(listed));
    vault().addProfile({ ...row(other), environment: null });
    const runtime = async () => Object.keys((await http("GET", "/runtime")).json.data as object);
    expect(await runtime()).toContain(listed);
    expect(await runtime()).not.toContain(other);
    rowOf(listed)!.enabled = false;
    expect(await runtime()).not.toContain(listed);
  });

  it("fails closed: with the data plane out of reach, every read and write is an error, never an empty list or a free name", async () => {
    const name = key("closed");
    vault().addProfile(standInEnvironment(name, config(name, "https://github.com/acme/closed.git"), { workspaceId: WS }));
    vault().state.unreachable = true;
    const answers = {
      adminList: (await http("GET", "/admin")).status,
      adminSwitch: (await adminSwitch(name, false)).status,
      adminSwitchBuiltIn: (await adminSwitch(builtInKey, false)).status,
      spacesList: (await http("GET", `/profiles?workspaceId=${WS}`)).status,
      adminSwitchOn: (await adminSwitch(name, true)).status,
      adminReset: (await adminReset(builtInKey)).status,
      runtimeList: (await http("GET", "/runtime")).status,
    };
    expect(answers).toEqual({ adminList: 502, adminSwitch: 502, adminSwitchBuiltIn: 502, spacesList: 502, adminSwitchOn: 502, adminReset: 502, runtimeList: 502 });
    vault().state.unreachable = false;
    // nothing changed meanwhile
    expect(rowOf(name)).toMatchObject({ enabled: true });
  });
});
