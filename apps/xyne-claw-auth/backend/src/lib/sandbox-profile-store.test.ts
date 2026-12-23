import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";

/** The data plane's answers, set per test: rows, or an error to throw (unreachable, refused). */
const dp = vi.hoisted(() => ({ rows: [] as unknown[], error: null as null | Error, filesError: null as null | Error, files: {} as Record<string, string>, fingerprint: "", asked: [] as unknown[], lists: [] as unknown[] }));
const logged = vi.hoisted(() => [] as string[]);
vi.mock("../logger.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  createLogger: () => ({ info: () => {}, error: () => {}, debug: () => {}, warn: (...args: unknown[]) => void logged.push(JSON.stringify(args)) }),
}));
vi.mock("./data-plane.js", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  listSandboxProfiles: vi.fn(async () => {
    if (dp.error) throw dp.error;
    return dp.rows;
  }),
  listSandboxOrgTokens: vi.fn(async (input: unknown) => {
    dp.lists.push(input);
    if (dp.error) throw dp.error;
    return [{ org: "github.com/acme", version: 1, requestedBy: "test-only-asker", approvedBy: "test-only-admin", approvedAt: new Date(0) }];
  }),
  sandboxEnvironmentFiles: vi.fn(async (input: unknown) => {
    dp.asked.push(input);
    if (dp.filesError) throw dp.filesError;
    return { key: "acme-web", files: dp.files, filesFingerprint: dp.fingerprint };
  }),
}));
// the queue: one waiting request, so only the data plane's part decides
vi.mock("../repositories/index.js", () => ({
  sandboxRepoConfigRequestRepository: {
    find: async () => null,
    list: async () => [],
    activeForKey: async () => null,
    people: async () => [],
  },
}));

const { DataPlaneError } = await import("./data-plane.js");
const store = await import("./sandbox-profile-store.js");
const { loadEffectiveRepoConfigs } = await import("./sandbox-repo-configs.js");
const { requestStoreOf } = await import("./sandbox-environment/requests.js");

const at = new Date(0);
const ORG = "org-1";
/** The signed-in admin a request store is made for (made up). */
const adminOf = (org: string) => ({ org, user: "test-only-admin" });
const listed = { clawOrg: ORG, createdBy: null, updatedBy: null, createdAt: at, updatedAt: at };
/** An approved environment's row, with `over` in it. */
const row = (key: string, over: Record<string, unknown>, clawOrg = ORG) => ({ ...listed, clawOrg, key, generated: true, config: { template: `${key}-workspace-template` }, enabled: true, workspaceId: "ws_1", ...over });
const builtInKey = "xyne-spaces";
const builtIn = DEFAULT_REPO_CONFIGS[builtInKey]!;
/** The row that says a built-in is switched off, with `over` in it. */
const offMark = (over: Record<string, unknown> = {}) => ({ ...listed, key: builtInKey, generated: false, config: {}, enabled: false, workspaceId: null, ...over });
const summaries = [{ path: "a.yaml", sha256: "0".repeat(64), bytes: 8 }];
/** The config an approval sends: the profile, and claw-auth's own record of the approval. */
const config = {
  template: "acme-web-workspace-template",
  approvedRequest: { fields: { name: "acme-web" }, files: summaries },
};
const environment = {
  requestId: "req-1",
  config,
  filesFingerprint: "f",
  settings: { repos: [{ repo: "github.com/acme/web", access: "rw" }], network: "package-sites" },
  requestedBy: "asker",
  approvedBy: "admin",
  approvedAt: at,
};
const who = { actor: { org: "org-1", user: "admin" }, passkey: { challenge: "TEST-ONLY", assertion: { id: "a", clientDataJSON: "b", authenticatorData: "c", signature: "d" } } };

describe("the one profile store: every read from the data plane, failing closed", () => {
  beforeEach(() => {
    dp.rows = [row("acme-web", environment), offMark()];
    dp.error = null;
    dp.filesError = null;
    dp.files = { "a.yaml": "kind: x\n" };
    dp.fingerprint = createHash("sha256").update(canonicalJson(dp.files)).digest("hex");
    dp.asked.length = 0;
    dp.lists.length = 0;
    logged.length = 0;
  });

  it("reads the org's list of git tokens only with the admin's passkey for it, for that admin, and once for one request", async () => {
    const without = requestStoreOf(adminOf(ORG));
    expect(without.readsOrgTokens).toBe(false);
    await expect(without.orgTokens()).rejects.toMatchObject({ status: 403, code: "admin-passkey-required" });
    expect(dp.lists).toEqual([]);
    const ours = requestStoreOf(adminOf(ORG), who.passkey);
    expect(ours.readsOrgTokens).toBe(true);
    // the data plane takes the passkey once: every caller of this request gets the one answer
    const [first, second] = await Promise.all([ours.orgTokens(), ours.orgTokens()]);
    expect([first.map((token) => token.org), await ours.orgTokens()]).toEqual([["github.com/acme"], second]);
    expect(dp.lists).toEqual([{ actor: adminOf(ORG), passkey: who.passkey }]);
    // another request reads it with its own
    await requestStoreOf(adminOf(ORG), who.passkey).orgTokens();
    expect(dp.lists).toHaveLength(2);
    // a refusal says what it means, a failure only that it failed
    dp.error = new DataPlaneError(403, "data plane refused: 403", "challenge-wrong-action");
    await expect(requestStoreOf(adminOf(ORG), who.passkey).orgTokens()).rejects.toMatchObject({ status: 403, code: "challenge-wrong-action" });
    dp.error = new DataPlaneError(503, "data plane unreachable");
    await expect(requestStoreOf(adminOf(ORG), who.passkey).orgTokens()).rejects.toMatchObject({ status: 502 });
  });

  it("reads every row once, and the generated environments among them", async () => {
    const { rows, environments } = await store.loadProfiles(ORG);
    expect(rows.map((entry) => [entry.key, entry.generated, entry.approvedRequestId, entry.offMark, entry.invalid])).toEqual([
      ["acme-web", true, "req-1", false, false],
      [builtInKey, false, null, true, false],
    ]);
    // an off mark reads as the built-in it switches off
    expect(rows[1]).toMatchObject({ config: builtIn, enabled: false, workspaceId: null });
    expect(environments).toEqual([
      {
        orgId: ORG,
        id: "req-1",
        key: "acme-web",
        workspaceId: "ws_1",
        enabled: true,
        config: { template: "acme-web-workspace-template" },
        fields: { name: "acme-web" },
        files: summaries,
        repos: ["github.com/acme/web"],
        // the signed list as the vault's settings keep it: what a change of the environment starts from
        approvedRepos: [{ repo: "github.com/acme/web", access: "rw" }],
        orgTokens: {},
        filesFingerprint: "f",
        requestedByUserId: "asker",
        approvedByUserId: "admin",
        approvedAt: at,
        updatedAt: at,
      },
    ]);
    // no reader gets claw-auth's record as part of the profile: not the runtime's list, not the template rule
    expect(JSON.stringify(rows)).not.toContain('"approvedRequest"');
    expect(rows[0]!.approvedConfig).toEqual({ template: "acme-web-workspace-template" });
  });

  it("keeps the branches the vault's settings name for a read and write repository", async () => {
    dp.rows = [row("acme-web", { ...environment, settings: { ...environment.settings, repos: [{ repo: "github.com/acme/web", access: "rw", push: ["dev", "fix/*"] }] } })];
    expect((await store.loadProfiles(ORG)).environments.map((entry) => entry.approvedRepos)).toEqual([[{ repo: "github.com/acme/web", access: "rw", push: ["dev", "fix/*"] }]]);
  });

  it("one org's profiles only: another org's row is nowhere, and only the cluster's own questions read every org's", async () => {
    dp.rows = [offMark(), row("acme-web", environment), row("their-web", { ...environment, requestId: "req-2" }, "org-2"), { clawOrg: "org-2", key: "their-broken", recordInvalid: true }];
    const own = await store.loadProfiles(ORG);
    expect([own.rows.map((entry) => entry.key), own.environments.map((entry) => entry.key), [...own.stored.keys()]]).toEqual([["acme-web", builtInKey], ["acme-web"], ["acme-web"]]);
    expect((await store.profileRows("org-2")).map((entry) => entry.key)).toEqual(["their-broken", "their-web"]);
    expect((await store.approvedEnvironments("org-2")).map((entry) => [entry.orgId, entry.id])).toEqual([["org-2", "req-2"]]);
    for (const none of [null, "", "org-3"]) expect(await store.loadProfiles(none)).toEqual({ rows: [], environments: [], stored: new Map() });
    expect((await store.loadEveryOrgsProfiles()).rows.map((entry) => [entry.orgId, entry.key])).toEqual([[ORG, "acme-web"], ["org-2", "their-broken"], ["org-2", "their-web"], [ORG, builtInKey]]);
    // the request queue of each org, the same way
    const [ours, theirs] = [requestStoreOf(adminOf(ORG)), requestStoreOf(adminOf("org-2"))];
    expect([await ours.find("req-2"), await ours.approvedOf("req-2"), await ours.activeForKey("their-web"), (await ours.list()).map((entry) => entry.id)]).toEqual([null, null, null, ["req-1"]]);
    expect([await theirs.find("req-1"), (await theirs.list("approved")).map((entry) => entry.id), (await theirs.approvedInUse()).length]).toEqual([null, ["req-2"], 1]);
    // a name is taken for both
    expect((await theirs.profilesOfEveryOrg()).map((entry) => entry.key)).toEqual(["acme-web", "their-broken", "their-web", builtInKey]);
    expect(Object.keys(await theirs.diskRecord())).not.toContain("acme-web (approved request)");
  });

  it("a repository added later is one a run may use, but not on the disk; the stored config stays whole, apart from the rows", async () => {
    const later = { template: "acme-web-workspace-template", repoUrl: "https://github.com/acme/web.git", auxRepos: [{ name: "api", url: "git@github.com:acme/api.git", defaultBranch: "main", workDir: "/workspace/api" }] };
    const kept = { ...later, approvedRequest: config.approvedRequest };
    dp.rows = [row("acme-web", { ...environment, config: kept })];
    const { rows, environments, stored } = await store.loadProfiles(ORG);
    expect(rows[0]).toMatchObject({ config: later, approvedConfig: { template: later.template, repoUrl: later.repoUrl } });
    expect(rows[0]!.approvedConfig).not.toHaveProperty("auxRepos");
    expect(environments[0]!.repos).toEqual(["github.com/acme/web", "github.com/acme/api"]);
    expect(stored.get("acme-web")).toEqual(kept);
  });

  it("an unreachable or failing data plane is an error (502) for every reader, never no profile or a free name", async () => {
    for (const error of [new DataPlaneError(503, "data plane unreachable: connect ECONNREFUSED"), new DataPlaneError(500, "x"), new DataPlaneError(502, "data plane: bad reply"), new Error("anything")]) {
      dp.error = error;
      const readers = {
        loadProfiles: () => store.loadProfiles(ORG),
        loadEveryOrgsProfiles: () => store.loadEveryOrgsProfiles(),
        profileRows: () => store.profileRows(ORG),
        approvedEnvironments: () => store.approvedEnvironments(ORG),
        // the request queue's reservations: the name, every profile's template, the approved request
        activeForKey: () => requestStoreOf(adminOf(ORG)).activeForKey("acme-web"),
        profilesOfEveryOrg: () => requestStoreOf(adminOf(ORG)).profilesOfEveryOrg(),
        approvedOf: () => requestStoreOf(adminOf(ORG)).approvedOf("req-1"),
        find: () => requestStoreOf(adminOf(ORG)).find("req-1"),
      };
      for (const [name, read] of Object.entries(readers)) {
        await expect(read(), name).rejects.toMatchObject({ status: 502, message: expect.stringContaining("refused") });
      }
    }
  });

  it("a row that is neither an environment nor an off mark is never used, for nobody, and only its key is logged", async () => {
    const usable = { slug: "x", name: "SECRET-NAME", description: "", repoUrl: "https://github.com/acme/web.git", defaultBranch: "main", workDir: "/workspace/web", template: "x-workspace-template", steps: [] };
    const login = "https://bot:TEST-ONLY-login@github.com/acme/web.git";
    const aux = (url: string) => [{ name: "lib", url, defaultBranch: "main", workDir: "/workspace/lib" }];
    const none = { generated: false, requestId: undefined };
    const others: Record<string, Record<string, unknown>> = {
      "a workspace's row no approval made": row("mine", { config: usable, ...none }),
      "a row of no workspace": row("mine", { config: usable, ...none, workspaceId: null }),
      "an empty row that is no built-in's": offMark({ key: "mine" }),
      "a config over a built-in": offMark({ config: { ...builtIn }, enabled: true }),
      "a config over a built-in that is off": offMark({ config: { ...builtIn } }),
      "an off mark that is on": offMark({ enabled: true }),
      "an off mark with a workspace": offMark({ workspaceId: "ws_1" }),
      "an environment under a built-in's key": row(builtInKey, { ...environment, config: usable }),
      "an environment with a login in its address": row("mine", { ...environment, config: { ...usable, repoUrl: login } }),
      "an environment with a login in an extra address": row("mine", { ...environment, config: { ...usable, auxRepos: aux(login) } }),
      "an environment with a web page for an address": row("mine", { ...environment, config: { ...usable, repoUrl: "https://github.com/acme/web/tree/main" } }),
    };
    for (const [what, other] of Object.entries(others)) {
      dp.rows = [other];
      logged.length = 0;
      const { rows, environments, stored } = await store.loadProfiles(ORG);
      expect([rows.length, rows[0], environments, stored.size], what).toEqual([1, expect.objectContaining({ key: other["key"], enabled: false, invalid: true, offMark: false, generated: false, config: {}, workspaceId: null, approvedRequestId: null }), [], 0]);
      expect([logged.length, logged[0]], what).toEqual([1, expect.stringContaining(`\\"${other["key"] as string}\\"`)]);
      expect(logged.join(), what).not.toMatch(/SECRET-NAME|TEST-ONLY-login|github\.com/);
      // no run gets it: it is off for the org the row is in, and a run of another org has the built-ins as they are in code
      const [org, otherOrg] = [await loadEffectiveRepoConfigs(ORG, "ws_1"), await loadEffectiveRepoConfigs("org-2", "ws_2")];
      expect([Object.hasOwn(org, other["key"] as string), otherOrg], what).toEqual([false, DEFAULT_REPO_CONFIGS]);
      // and its name stays taken
      expect((await requestStoreOf(adminOf("org-2")).profilesOfEveryOrg()).map((entry) => entry.key), what).toEqual([other["key"]]);
    }
  });

  it("a row that doesn't check keeps its name and is switched off; a record that does not check is never part of the profile", async () => {
    dp.rows = [row("acme-web", environment), { clawOrg: ORG, key: "broken", recordInvalid: true }];
    const { rows, environments } = await store.loadProfiles(ORG);
    expect(rows.find((entry) => entry.key === "broken")).toMatchObject({ enabled: false, invalid: true, generated: false, config: {} });
    expect(environments.map((entry) => entry.key)).toEqual(["acme-web"]);
    // an environment whose row has no record of its request, or one that does not check
    for (const changed of [{ template: "t" }, { template: "t", approvedRequest: { fields: {} } }, { template: "t", approvedRequest: { ...config.approvedRequest, more: 1 } }]) {
      dp.rows = [row("acme-web", { ...environment, config: changed })];
      expect((await store.profileRows(ORG))[0]!.config).toEqual({ template: "t" });
      expect((await store.approvedEnvironments(ORG))[0]).toMatchObject({ fields: null, files: null });
    }
  });

  it("an approved environment's files: the admin's passkey goes with the call, and only the files their fingerprint names are taken", async () => {
    expect(await store.approvedEnvironmentFiles(who, "req-1")).toEqual({
      key: "acme-web",
      files: [{ path: "a.yaml", content: "kind: x\n", sha256: createHash("sha256").update("kind: x\n").digest("hex") }],
      filesFingerprint: dp.fingerprint,
    });
    expect(dp.asked).toEqual([{ ...who, requestId: "req-1" }]);
    dp.files = { "a.yaml": "kind: y\n" };
    await expect(store.approvedEnvironmentFiles(who, "req-1")).rejects.toMatchObject({ status: 502, message: expect.stringContaining("fingerprint") });
  });

  it("an approved environment's files: a 404 is 'no files', a refused passkey says its reason, anything else refuses", async () => {
    dp.filesError = new DataPlaneError(404, "x", "not-found");
    await expect(store.approvedEnvironmentFiles(who, "req-1")).rejects.toMatchObject({ status: 404 });
    dp.filesError = new DataPlaneError(403, "x", "challenge-wrong-action");
    await expect(store.approvedEnvironmentFiles(who, "req-1")).rejects.toMatchObject({ status: 403, code: "challenge-wrong-action" });
    dp.filesError = new DataPlaneError(503, "data plane unreachable");
    await expect(store.approvedEnvironmentFiles(who, "req-1")).rejects.toMatchObject({ status: 502 });
  });
});
