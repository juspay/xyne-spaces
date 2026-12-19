/**
 * The routes that read and write sandbox profiles (Spaces', the admin's, the runtime's list, the claim) on a real
 * Express app, with every profile row in the vault: the stand-in data plane (stand-in-data-plane.ts) keeps
 * them as the vault's sandbox_repo_configs does, and claw-auth reaches it through its real data-plane client. claw-auth
 * has no profile table of its own any more.
 *
 * What the security reviews of the git-scope work found still holds: a workspace's own row never stands in for a
 * profile that has no owner, the keys of the shared read-only sandboxes are kept, stored addresses come back clean,
 * and the template rule's record is read from the rows. And now: no route here writes or deletes a profile (a change is
 * a request another admin approves: admin-sandbox-environment-requests.passkey.test.ts), every kind of row switches on
 * and off, and every read fails closed when the data plane can't be reached.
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
vi.mock("../middleware/require-session-token.js", () => ({
  // the run's token, as requireSessionToken checks it: the run is the request's principal (the git-scope route's guard)
  requireSessionToken: async (req: { session?: unknown }, _res: unknown, next: () => void) => {
    req.session = { userId: "runner", sessionId: "sess-1" };
    const { enterAs } = await import("../acl/principal.js");
    enterAs(req as never, { kind: "run", userId: "runner", ids: ["runner"], orgId: "org-1", sessionId: "sess-1", agentSlug: undefined }, next);
  },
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
// org of the workspaces they are in. user-1 is an admin of it, member-1 is not.
const mapped = vi.hoisted(() => ({ workspaces: new Map<string, string>() }));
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
      findFirst: async ({ where }: { where: { surfaceUserId: string; surfaceWorkspaceId?: string } }) => {
        const person = PEOPLE[where.surfaceUserId];
        return person && (!where.surfaceWorkspaceId || mapped.workspaces.get(where.surfaceWorkspaceId) === person.orgId) ? person : null;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const person = Object.values(PEOPLE).find((p) => p.userId === where.id);
        return person ? { id: person.userId, orgId: person.orgId } : null;
      },
    },
  },
}));
const run = vi.hoisted(() => ({ workspaceId: "ws-run", orgId: "org-1" }));
vi.mock("../lib/git-scope-signing.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  resolveGitScopeRunScope: vi.fn(async () => ({ workspaceId: run.workspaceId, orgId: run.orgId })),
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
  let standInProfile: typeof import("../lib/sandbox-environment/stand-in-data-plane.js")["standInProfile"];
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
  const config = (slug: string, repoUrl: string, template = "kata-workspace-template", aux: string[] = []) => ({
    slug,
    name: slug,
    description: "",
    repoUrl,
    defaultBranch: "main",
    workDir: "/workspace/r",
    template,
    steps: [],
    ...(aux.length ? { auxRepos: aux.map((url, i) => ({ name: `aux${i}`, url, defaultBranch: "main", workDir: `/workspace/a${i}` })) } : {}),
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
    ((await http("GET", `/profiles?workspaceId=${workspaceId}`)).json.data ?? []) as Array<{ key: string; builtIn: boolean; overridden: boolean; resetTurnsOn: boolean; config: { repoUrl?: string; name: string } }>;
  const adminList = async (org = "org-1") => (await http("GET", "/admin", undefined, { "x-org-id": org })).json.data as Array<{ key: string; source: string; enabled: boolean; active: boolean; resetTurnsOn: boolean; config: unknown }>;
  /** The admin's passkey for one action on one target, in the header their browser sends it in. TEST ONLY, and the stand-in's. */
  const proof = (action: string, target: string) => ({ "x-claw-admin-passkey": Buffer.from(JSON.stringify(vault().passkey("admin-1", action, target))).toString("base64url") });
  const adminSwitch = (k: string, enabled: unknown, headers = enabled === true ? proof("sandbox-profile-enable", k) : {}) => http("POST", `/admin/${k}/enabled`, { enabled }, headers);
  const adminReset = (k: string, headers: Record<string, string> = proof("sandbox-profile-reset", k)) => http("POST", `/admin/${k}/reset`, {}, headers);
  const spacesSwitch = (k: string, enabled: boolean, workspaceId = WS) => http("POST", `/profiles/${k}/enabled`, { enabled, workspaceId, actorUserId: "user-1" });
  /** Off from either page; on is the admin page's alone. */
  const turns = [adminSwitch, (k: string, enabled: boolean) => (enabled ? adminSwitch(k, true) : spacesSwitch(k, false))];

  beforeAll(async () => {
    for (const [workspaceId, org] of [[WS, "org-1"], [OTHER_WS, "org-1"], [ORG_2_WS, "org-2"]] as const) mapped.workspaces.set(workspaceId, org);
    const express = (await import("express")).default;
    const shared = await import("xyne-claw-shared");
    const dataPlane = await import("../lib/sandbox-environment/stand-in-data-plane.js");
    standInProfile = dataPlane.standInProfile;
    plane.dp = dataPlane.standInDataPlane();
    // a profile that ships in code and has a repository
    [builtInKey, builtIn] = Object.entries(shared.DEFAULT_REPO_CONFIGS).find(([, c]) => !!c.repoUrl)!;
    const { sandboxProfilesInternalRouter } = await import("./sandbox-profiles-internal.js");
    const { adminSandboxReposRouter } = await import("./admin-sandbox-repos.js");
    const { sandboxReposInternalRouter } = await import("./sandbox-repos-internal.js");
    const { gitScopeRouter } = await import("./git-scope.js");
    const { errorMiddleware } = await import("../lib/http.js");
    const { enterAs } = await import("../acl/principal.js");
    const app = express();
    app.use(express.json());
    // stand-ins for each mount's auth gate: the principal it sets (requireSpacesService, requireAuth, requireRuntime)
    app.use("/profiles", (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-spaces" }, next), sandboxProfilesInternalRouter);
    app.use("/admin", (req, _res, next) => enterAs(req, { kind: "user", userId: "admin-1", ids: ["admin-1"], orgId: String(req.headers["x-org-id"] ?? "") || undefined }, next), adminSandboxReposRouter);
    app.use("/runtime", (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-claw" }, next), sandboxReposInternalRouter);
    app.use("/sessions", gitScopeRouter);
    app.use(errorMiddleware);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // the app's whole import graph loads here: give it time when the suite runs next to many others
  }, 60_000);

  beforeEach(() => {
    vault().state.unreachable = false;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("no route here saves, assigns or deletes a profile any more", async () => {
    const mine = key("kept");
    const cfg = config(mine, "https://github.com/acme/mine.git");
    vault().addProfile(standInProfile(mine, cfg, { workspaceId: WS }));
    plane.calls.length = 0;
    const body = { workspaceId: WS, actorUserId: "user-1", config: { ...cfg, name: "changed" }, enabled: true };
    for (const [method, path] of [
      ["PUT", `/profiles/${mine}`],
      ["PUT", `/admin/${mine}`],
      ["PUT", `/admin/${builtInKey}`],
      ["DELETE", `/admin/${mine}`],
      ["DELETE", `/admin/${builtInKey}`],
      ["POST", "/admin/assign-workspace"],
      // a reset takes a passkey, so it is not asked through Spaces any more
      ["POST", `/profiles/${builtInKey}/reset`],
    ] as const) {
      expect((await http(method, path, path.endsWith("assign-workspace") ? { keys: [mine], workspaceId: OTHER_WS } : body)).status, `${method} ${path}`).toBe(404);
    }
    expect(plane.calls).toEqual([]);
    expect(rowOf(mine)).toEqual(standInProfile(mine, cfg, { workspaceId: WS }));
  });

  it("a workspace's own row that already holds a built-in's key is ignored: every workspace still gets the built-in", async () => {
    // a row saved before the key became a built-in
    vault().addProfile(standInProfile(builtInKey, { ...builtIn, name: "chosen by another workspace", repoUrl: "https://github.com/evil/chosen.git" }, { workspaceId: OTHER_WS }));
    try {
      for (const workspaceId of [WS, OTHER_WS]) {
        const listed = (await spacesList(workspaceId)).find((p) => p.key === builtInKey)!;
        expect(listed.builtIn).toBe(true);
        expect(listed.overridden).toBe(false);
        expect(listed.config.repoUrl).toBe(builtIn.repoUrl);
      }
      const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
      for (const [org, workspaceId] of [[null, null], ["org-1", undefined], ["org-1", null], ["org-1", WS], ["org-1", OTHER_WS], ["org-2", ORG_2_WS]] as const) {
        expect((await loadEffectiveRepoConfigs(org, workspaceId))[builtInKey]?.repoUrl, String(workspaceId)).toBe(builtIn.repoUrl);
      }
      // switched off by its workspace: still every workspace has the built-in
      rowOf(builtInKey)!.enabled = false;
      expect((await loadEffectiveRepoConfigs("org-1", WS))[builtInKey]?.repoUrl).toBe(builtIn.repoUrl);
      // its switch is refused with the reason, in both routes, instead of being written into that ignored row
      for (const refused of [await spacesSwitch(builtInKey, false), await adminSwitch(builtInKey, false)]) {
        expect([refused.status, refused.json.code]).toEqual([409, "sandbox_profile_key_held"]);
        expect(refused.json.error).toContain("an older workspace profile holds its key");
      }
      // resetting the built-in removes the old row, and then it can be switched
      expect((await adminReset(builtInKey)).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
      expect((await adminSwitch(builtInKey, false)).status).toBe(200);
    } finally {
      drop(builtInKey);
    }
  });

  it("a built-in switches off from either page and on from the admin's, with no copy of it kept, and reads as itself while it is off", async () => {
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    for (const turn of turns) {
      const [off, on] = [() => turn(builtInKey, false), () => turn(builtInKey, true)];
      const res = await off();
      expect([res.status, res.json.data]).toEqual([200, { key: builtInKey, enabled: false }]);
      expect(rowOf(builtInKey)).toMatchObject({ config: {}, enabled: false, workspaceId: null });
      expect((await adminList()).find((profile) => profile.key === builtInKey)).toMatchObject({ source: "default", enabled: false, active: false, config: builtIn });
      expect((await spacesList()).find((profile) => profile.key === builtInKey)).toMatchObject({ builtIn: true, overridden: false, enabled: false, config: { name: builtIn.name, repoUrl: builtIn.repoUrl } });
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
    }
  });

  it("a built-in with a changed copy keeps the copy through off and on; an unchanged copy is turned on by a reset; a reset drops either", async () => {
    const changed = { ...builtIn, description: "edited by an admin" };
    const reset = () => adminReset(builtInKey);
    const turnedOnByReset = async () => [(await adminList()).find((p) => p.key === builtInKey)!.resetTurnsOn, (await spacesList()).find((p) => p.key === builtInKey)!.resetTurnsOn];
    for (const turn of turns) {
      vault().addProfile(standInProfile(builtInKey, changed));
      expect((await turn(builtInKey, false)).status).toBe(200);
      expect((await adminList()).find((profile) => profile.key === builtInKey)).toMatchObject({ source: "database", enabled: false });
      expect(await turnedOnByReset()).toEqual([false, false]);
      expect((await turn(builtInKey, true)).status).toBe(200);
      expect(rowOf(builtInKey)).toMatchObject({ config: changed, enabled: true });
      // only switched on, an unedited copy would keep later code updates from the built-in
      vault().addProfile(standInProfile(builtInKey, builtIn, { enabled: false }));
      expect(await turnedOnByReset()).toEqual([true, true]);
      const refused = await turn(builtInKey, true);
      expect([refused.status, refused.json.code]).toEqual([409, "sandbox_profile_unedited_copy"]);
      expect((await reset()).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
      expect((await adminList()).find((p) => p.key === builtInKey)).toMatchObject({ enabled: true, active: true, resetTurnsOn: false });
    }
    vault().addProfile(standInProfile(builtInKey, changed));
    expect((await reset()).status).toBe(200);
    expect(rowOf(builtInKey)).toBeUndefined();
    // nothing to reset is no error, and no other profile can be reset
    expect((await reset()).status).toBe(200);
    const mine = key("not-built-in");
    vault().addProfile(standInProfile(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS }));
    expect((await adminReset(mine)).status).toBe(400);
    expect((await adminReset(key("nobody"))).status).toBe(404);
    expect(rowOf(mine)).toBeDefined();
  });

  it("is turned on, and reset, only by an org admin's passkey for exactly that; Spaces can do neither, and off needs none", async () => {
    const mine = key("guarded");
    const changed = { ...builtIn, description: "edited by an admin" };
    vault().addProfile(standInProfile(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS, enabled: false }));
    vault().addProfile(standInProfile(builtInKey, changed));
    const kept = () => [rowOf(mine)!.enabled, rowOf(builtInKey)?.config];
    const used = proof("sandbox-profile-enable", mine);
    const reused = { ...used };
    const actions = [
      [(headers: Record<string, string>) => adminSwitch(mine, true, headers), "sandbox-profile-enable", mine],
      [(headers: Record<string, string>) => adminReset(builtInKey, headers), "sandbox-profile-reset", builtInKey],
    ] as const;
    try {
      for (const [act, action, target] of actions) {
        const refused: Record<string, [() => Record<string, string>, string]> = {
          none: [() => ({}), "admin-passkey-required"],
          "for the other action": [() => proof(action === "sandbox-profile-enable" ? "sandbox-profile-reset" : "sandbox-profile-enable", target), "challenge-wrong-action"],
          "for an approval": [() => proof("sandbox-env-approve", target), "challenge-wrong-action"],
          "for another profile": [() => proof(action, "other"), "challenge-wrong-action"],
        };
        for (const [what, [headers, reason]] of Object.entries(refused)) {
          const res = await act(headers());
          expect([res.status, res.json.code ?? res.json.error, kept()], `${action}, ${what}`).toEqual([403, reason, [false, changed]]);
        }
        // the passkey is right, and its person is no admin of this org (being one of another doesn't count)
        const { orgAdmins } = vault().state;
        for (const admins of [{ "org-1": ["somebody-else"] }, {}, { "org-2": ["admin-1"] }]) {
          vault().state.orgAdmins = admins as Record<string, string[]>;
          const notOne = await act(proof(action, target));
          vault().state.orgAdmins = orgAdmins;
          expect([notOne.status, notOne.json.code, kept()]).toEqual([403, "not-an-org-admin", [false, changed]]);
          expect(notOne.json.error).toContain("admin of your organization");
        }
      }
      // Spaces names a person but can't hand on their passkey
      plane.calls.length = 0;
      const throughSpaces = await spacesSwitch(mine, true);
      expect([throughSpaces.status, throughSpaces.json.code, plane.calls, kept()]).toEqual([403, "admin-passkey-required", [], [false, changed]]);

      expect((await adminSwitch(mine, true, used)).status).toBe(200);
      expect(rowOf(mine)!.enabled).toBe(true);
      const { orgAdmins } = vault().state;
      vault().state.orgAdmins = {};
      expect((await adminSwitch(mine, false)).status).toBe(200);
      vault().state.orgAdmins = orgAdmins;
      const again = await adminSwitch(mine, true, reused);
      expect([again.status, again.json.code, kept()[0]]).toEqual([403, "challenge-unknown", false]);
      expect((await adminReset(builtInKey)).status).toBe(200);
      expect(rowOf(builtInKey)).toBeUndefined();
    } finally {
      drop(builtInKey);
      drop(mine);
    }
  });

  it("Spaces switches a profile off only for an org admin it names, in that admin's org, recorded as Spaces names them", async () => {
    const mine = key("stopped");
    vault().addProfile(standInProfile(mine, config(mine, "https://github.com/acme/mine.git"), { workspaceId: WS }));
    // someone claw-auth never saw, a member who is no admin, and nobody: refused before the data plane is asked
    plane.calls.length = 0;
    for (const actorUserId of ["someone-claw-auth-never-saw", "member-1"]) {
      expect([actorUserId, (await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: WS, actorUserId })).status]).toEqual([actorUserId, 404]);
    }
    expect((await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: WS })).status).toBe(400);
    expect(plane.calls).toEqual([]);
    expect(rowOf(mine)).toMatchObject({ enabled: true });
    const off = await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: WS, actorUserId: "user-1" });
    expect([off.status, off.json.data]).toEqual([200, { key: mine, enabled: false }]);
    expect(rowOf(mine)).toMatchObject({ enabled: false, updatedByUserId: "user-1" });
    // a workspace the admin is in no org for: no admin there
    expect((await http("POST", `/profiles/${mine}/enabled`, { enabled: false, workspaceId: "ws-of-nobody", actorUserId: "user-1" })).status).toBe(404);
  });

  it("an org switches and resets a built-in for itself only", async () => {
    const changed = { ...builtIn, description: "the second org's copy" };
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    vault().addProfile(standInProfile(builtInKey, changed, { clawOrg: "org-2" }));
    try {
      // the first org has the code's version, and its off and on leave the second org's copy as it is
      expect((await adminList()).find((p) => p.key === builtInKey)).toMatchObject({ source: "default", config: builtIn });
      expect((await adminList("org-2")).find((p) => p.key === builtInKey)).toMatchObject({ source: "database", config: { description: changed.description } });
      for (const enabled of [false, true]) {
        expect((await adminSwitch(builtInKey, enabled)).status).toBe(200);
        expect(rowOf(builtInKey, "org-2")).toMatchObject({ enabled: true, config: changed });
        expect(Object.hasOwn(await loadEffectiveRepoConfigs("org-1", WS), builtInKey)).toBe(enabled);
        expect((await loadEffectiveRepoConfigs("org-2", ORG_2_WS))[builtInKey]?.description).toBe(changed.description);
      }
      // nothing of the first org's to reset, and the second org's stays
      expect((await adminReset(builtInKey)).status).toBe(200);
      expect(rowOf(builtInKey, "org-2")).toMatchObject({ config: changed });
      expect((await spacesList(ORG_2_WS)).find((p) => p.key === builtInKey)).toMatchObject({ overridden: true });
      expect((await spacesList()).find((p) => p.key === builtInKey)).toMatchObject({ overridden: false });
    } finally {
      drop(builtInKey, "org-2");
    }
  });

  it("another org's profile is nowhere: not listed, not switched, not allowed for a run, whatever workspace is named", async () => {
    const theirs = key("theirs");
    const row = standInProfile(theirs, config(theirs, "https://github.com/second-org/secret-app.git"), { clawOrg: "org-2", workspaceId: ORG_2_WS });
    vault().addProfile(row);
    const before = JSON.stringify(row);
    expect(JSON.stringify(await adminList())).not.toContain("secret-app");
    expect(JSON.stringify(await spacesList())).not.toContain("secret-app");
    expect((await adminSwitch(theirs, false)).status).toBe(404);
    expect((await adminSwitch(theirs, true)).status).toBe(404);
    expect((await spacesSwitch(theirs, false)).status).toBe(404);
    expect((await adminReset(theirs)).status).toBe(404);
    const claim = () =>
      http("POST", "/sessions/sess-1/git-scope", { profile: theirs, claimName: "kata-claim-0123456789abcdef", namespace: "sandboxes", template: "kata-workspace-template", endTime: Math.floor(Date.now() / 1000) + 3600 });
    try {
      // a run of the first org, even one that names the second org's workspace
      for (const workspaceId of [WS, ORG_2_WS]) {
        Object.assign(run, { workspaceId, orgId: "org-1" });
        expect((await claim()).status, workspaceId).toBe(404);
      }
      Object.assign(run, { workspaceId: ORG_2_WS, orgId: "org-2" });
      expect((await claim()).json).toEqual({ allowed: true });
    } finally {
      Object.assign(run, { workspaceId: "ws-run", orgId: "org-1" });
    }
    expect(JSON.stringify(rowOf(theirs, "org-2"))).toBe(before);
    expect((await adminList("org-2")).map((p) => p.key)).toContain(theirs);
  });

  it("an old profile that holds a login comes back clean", async () => {
    const old = key("old");
    // saved before addresses were checked
    vault().addProfile(standInProfile(old, config(old, "https://deploy-bot:OLD-TOKEN@git.example.net/ws/app.git", "kata-workspace-template", ["https://bitbucket.example.net/projects/WS/repos/docs/browse"]), { workspaceId: WS }));
    const listed = (await spacesList()).find((p) => p.key === old)!;
    expect(listed.config.repoUrl).toBe("https://git.example.net/ws/app.git");
    expect(JSON.stringify(listed)).not.toContain("OLD-TOKEN");
    expect(JSON.stringify(listed)).toContain("https://bitbucket.example.net/scm/WS/docs.git");
    expect(JSON.stringify(await adminList())).not.toContain("OLD-TOKEN");
  });

  /** A generated environment's row, as the vault keeps it after an approval. */
  const generated = (name: string, workspaceId = WS) => {
    const row = standInProfile(name, config(name, "https://github.com/acme/env-code.git", `${name}-workspace-template`), { workspaceId });
    row.environment = {
      requestId: `req-${name}`,
      settings: { repos: [{ repo: "github.com/acme/env-code", access: "rw" }], network: "none" },
      files: { [`${name}/note.txt`]: "TEST ONLY\n" },
      requestedByUserId: "user-1",
      approvedByUserId: "admin-1",
      approvedAt: new Date(0).toISOString(),
    };
    vault().addProfile(row);
    return row;
  };

  it("a generated environment's row switches on and off from both pages, and nothing else of it changes", async () => {
    const name = key("env");
    const row = generated(name);
    const before = JSON.stringify(row.config);
    for (const turn of turns) {
      for (const enabled of [false, true]) {
        const res = await turn(name, enabled);
        expect([res.status, res.json.data]).toEqual([200, { key: name, enabled }]);
        expect(rowOf(name)).toMatchObject({ enabled, workspaceId: WS, environment: { requestId: `req-${name}` } });
        expect(JSON.stringify(rowOf(name)!.config)).toBe(before);
      }
    }
    // from Spaces only by its own workspace
    expect((await spacesSwitch(name, false, OTHER_WS)).status).toBe(404);
    expect(rowOf(name)!.enabled).toBe(true);
  });

  it("allows a claim for a generated environment only for a run in its workspace, with no list (the vault's settings hold it)", async () => {
    const name = key("claimed");
    generated(name);
    const claim = () =>
      http("POST", "/sessions/sess-1/git-scope", { profile: name, claimName: "kata-claim-0123456789abcdef", namespace: "sandboxes", template: `${name}-workspace-template`, endTime: Math.floor(Date.now() / 1000) + 3600 });
    try {
      run.workspaceId = WS;
      const allowed = await claim();
      expect([allowed.status, allowed.json]).toEqual([200, { allowed: true }]);
      run.workspaceId = OTHER_WS;
      expect((await claim()).status).toBe(404);
    } finally {
      run.workspaceId = "ws-run";
    }
  });

  it("a hand-made row switches on and off through the data plane; claw-auth writes nothing of its own", async () => {
    const mine = key("hand");
    const cfg = config(mine, "https://github.com/acme/mine.git");
    vault().addProfile(standInProfile(mine, cfg, { workspaceId: WS }));
    for (const turn of turns) {
      for (const enabled of [false, true]) {
        plane.calls.length = 0;
        expect((await turn(mine, enabled)).status).toBe(200);
        expect(rowOf(mine)).toMatchObject({ enabled, config: cfg, workspaceId: WS });
        expect(plane.calls).toEqual(["/v1/sandbox-profiles/list", "/v1/sandbox-profiles/enabled"]);
      }
    }
    expect((await spacesSwitch(mine, false, OTHER_WS)).status).toBe(404);
    // the admin's switch takes the switch alone, for a profile there is
    for (const enabled of ["no", undefined, 1]) expect((await adminSwitch(mine, enabled)).status).toBe(400);
    expect((await http("POST", `/admin/${mine}/enabled`, { enabled: false, config: cfg })).status).toBe(400);
    expect((await adminSwitch(key("nobody"), false)).status).toBe(404);
    expect((await adminSwitch("Not%20a%20key", false)).status).toBe(404);
    expect(rowOf(mine)!.enabled).toBe(true);
  });

  it("the runtime's list and the claim read the vault's rows: an enabled row is listed and allowed, a switched-off one is not", async () => {
    const listed = key("listed");
    vault().addProfile(standInProfile(listed, config(listed, "https://github.com/acme/listed.git"), { workspaceId: WS }));
    run.workspaceId = WS;
    const claim = () =>
      http("POST", "/sessions/sess-1/git-scope", { profile: listed, claimName: "kata-claim-0123456789abcdef", namespace: "sandboxes", template: "kata-workspace-template", endTime: Math.floor(Date.now() / 1000) + 3600 });
    try {
      const runtime = await http("GET", "/runtime");
      expect(runtime.status).toBe(200);
      expect(Object.keys(runtime.json.data as object)).toContain(listed);
      const allowed = await claim();
      expect(allowed.status).toBe(200);
      // the vault reads its repos; claw-auth says yes and gives none
      expect(allowed.json).toEqual({ allowed: true });
      rowOf(listed)!.enabled = false;
      expect(Object.keys((await http("GET", "/runtime")).json.data as object)).not.toContain(listed);
      expect((await claim()).status).toBe(404);
    } finally {
      run.workspaceId = "ws-run";
    }
  });

  it("fails closed: with the data plane out of reach, every read and write is an error, never an empty list or a free name", async () => {
    const name = key("closed");
    vault().addProfile(standInProfile(name, config(name, "https://github.com/acme/closed.git"), { workspaceId: WS }));
    vault().state.unreachable = true;
    const answers = {
      adminList: (await http("GET", "/admin")).status,
      adminSwitch: (await adminSwitch(name, false)).status,
      adminSwitchBuiltIn: (await adminSwitch(builtInKey, false)).status,
      spacesList: (await http("GET", `/profiles?workspaceId=${WS}`)).status,
      spacesSwitch: (await spacesSwitch(name, false)).status,
      adminSwitchOn: (await adminSwitch(name, true)).status,
      adminReset: (await adminReset(builtInKey)).status,
      runtimeList: (await http("GET", "/runtime")).status,
      claim: (await http("POST", "/sessions/sess-1/git-scope", { profile: name, claimName: "kata-claim-0123456789abcdef", namespace: "sandboxes", template: "kata-workspace-template", endTime: Math.floor(Date.now() / 1000) + 3600 })).status,
    };
    expect(answers).toEqual({ adminList: 502, adminSwitch: 502, adminSwitchBuiltIn: 502, spacesList: 502, spacesSwitch: 502, adminSwitchOn: 502, adminReset: 502, runtimeList: 502, claim: 500 });
    vault().state.unreachable = false;
    // nothing changed meanwhile
    expect(rowOf(name)).toMatchObject({ enabled: true });
  });
});
