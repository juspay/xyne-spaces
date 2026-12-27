/**
 * The two routes that save sandbox profiles (the Spaces one and the admin one) on a real Express
 * app with a real Postgres, for what the security reviews of the git-scope work found:
 * a workspace's own row never stands in for a profile that has no owner, the keys of the shared
 * read-only sandboxes are kept, stored addresses come back clean, and the template rule's record
 * is read from the table. Every row is one org's: an org's edit of a built-in is its own.
 *
 * Needs a throwaway database with the schema pushed:
 *   GIT_SCOPE_TEST_DATABASE_URL=postgresql://user@127.0.0.1:PORT/db pnpm exec vitest run src/routes/sandbox-profile-routes.integration.test.ts
 * Skipped without it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const DB_URL = process.env["GIT_SCOPE_TEST_DATABASE_URL"];

vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] = "11".repeat(32);
  if (process.env["GIT_SCOPE_TEST_DATABASE_URL"]) process.env["DATABASE_URL"] = process.env["GIT_SCOPE_TEST_DATABASE_URL"];
});
// both orgs have every built-in that lists repos
vi.mock("../lib/data-plane.js", async (orig) => ({
  ...(await orig<typeof import("../lib/data-plane.js")>()),
  orgSandboxProfiles: async () => Object.entries((await import("xyne-claw-shared")).DEFAULT_REPO_CONFIGS).map(([profile, c]) => ({ profile, template: c.template, repos: [] })),
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));

describe.skipIf(!DB_URL)("saving sandbox profiles (real app, real database)", () => {
  let server: Server;
  let baseUrl: string;
  let prisma: typeof import("../db.js").prisma;
  let builtInKey: string;
  let builtIn: import("xyne-claw-shared").RepoSetupConfig;
  const tag = randomUUID().slice(0, 8);
  const made: string[] = [];
  const key = (name: string): string => {
    const k = `${name}-${tag}`;
    made.push(k);
    return k;
  };
  const WS = `ws-${tag}`;
  const OTHER_WS = `ws-other-${tag}`;
  const ORG = `org-${tag}`;
  const OTHER_ORG = `org-other-${tag}`;
  // the Spaces user, a claw user by the same id in ORG (spacesUserOrg's fallback)
  const USER = `user-${tag}`;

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
      headers: { "content-type": "application/json", ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { data?: unknown; error?: string } };
  }
  /** The Spaces route: create or update one profile as a member of `workspaceId`. */
  const spacesSave = (k: string, cfg: unknown, create: boolean, workspaceId = WS) =>
    http("PUT", `/profiles/${k}`, { workspaceId, actorUserId: USER, config: cfg, ...(create ? { create: true } : {}) });
  const spacesList = async (workspaceId = WS) =>
    ((await http("GET", `/profiles?workspaceId=${workspaceId}&userId=${USER}`)).json.data ?? []) as Array<{ key: string; builtIn: boolean; enabled: boolean; overridden: boolean; config: { repoUrl?: string; name: string; description: string } }>;
  const adminSave = (k: string, body: Record<string, unknown>) => http("PUT", `/admin/${k}`, body, { "x-org-id": ORG });
  const row = (k: string) => prisma.sandboxRepoConfig.findUnique({ where: { orgId_key: { orgId: ORG, key: k } } });

  beforeAll(async () => {
    const express = (await import("express")).default;
    ({ prisma } = await import("../db.js"));
    const shared = await import("xyne-claw-shared");
    // a profile that ships in code and has a repository
    [builtInKey, builtIn] = Object.entries(shared.DEFAULT_REPO_CONFIGS).find(([k, c]) => !!c.repoUrl && !shared.isSharedSandboxProfileKey(k))!;
    for (const id of [ORG, OTHER_ORG]) await prisma.organization.create({ data: { id, name: `Org ${id}`, createdBy: "test" } });
    await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, name: USER, orgId: ORG } });
    const { sandboxProfilesInternalRouter } = await import("./sandbox-profiles-internal.js");
    const { adminSandboxReposRouter } = await import("./admin-sandbox-repos.js");
    const app = express();
    app.use(express.json());
    app.use("/profiles", sandboxProfilesInternalRouter);
    app.use("/admin", adminSandboxReposRouter);
    // the routes throw HttpError; answer the way the service's error handler does
    app.use((err: { status?: number; message?: string }, _req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }, _next: unknown) => {
      res.status(err.status ?? 500).json({ success: false, error: err.message });
    });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prisma) {
      await prisma.sandboxRepoConfig.deleteMany({ where: { orgId: { in: [ORG, OTHER_ORG] } } });
      await prisma.user.deleteMany({ where: { id: USER } });
      await prisma.organization.deleteMany({ where: { id: { in: [ORG, OTHER_ORG] } } });
      await prisma.$disconnect();
    }
  });

  it("a workspace cannot save a profile under a shared read-only sandbox's key, through either route", async () => {
    for (const shared of ["sbx-git", "sbx-git-public"]) {
      expect((await spacesSave(shared, config(shared, "https://github.com/acme/mine.git"), true)).status).toBe(409);
      const admin = await adminSave(shared, { config: config(shared, "https://github.com/acme/mine.git"), workspaceId: WS });
      expect(admin.status).toBe(400);
      expect(admin.json.error).toContain("kept for the shared read-only sandbox");
    }
    expect(await prisma.sandboxRepoConfig.count({ where: { orgId: ORG, key: { in: ["sbx-git", "sbx-git-public"] } } })).toBe(0);
  });

  it("a workspace cannot create a profile under the key of a profile that ships in code", async () => {
    expect((await spacesSave(builtInKey, config(builtInKey, "https://github.com/acme/mine.git"), true)).status).toBe(409);
  });

  it("a workspace's own row that already holds a built-in's key is ignored: every workspace still gets the built-in", async () => {
    // a row saved before the key became a built-in
    await prisma.sandboxRepoConfig.create({
      data: { orgId: ORG, key: builtInKey, workspaceId: OTHER_WS, enabled: true, config: { ...builtIn, name: "chosen by another workspace", repoUrl: "https://github.com/evil/chosen.git" } },
    });
    try {
      for (const workspaceId of [WS, OTHER_WS]) {
        const listed = (await spacesList(workspaceId)).find((p) => p.key === builtInKey)!;
        expect(listed.builtIn).toBe(true);
        expect(listed.overridden).toBe(false);
        expect(listed.config.repoUrl).toBe(builtIn.repoUrl);
      }
      const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
      for (const workspaceId of [undefined, null, WS, OTHER_WS]) {
        expect((await loadEffectiveRepoConfigs(ORG, workspaceId))[builtInKey]?.repoUrl, String(workspaceId)).toBe(builtIn.repoUrl);
      }
      // switched off by its workspace: still every workspace has the built-in
      await prisma.sandboxRepoConfig.update({ where: { orgId_key: { orgId: ORG, key: builtInKey } }, data: { enabled: false } });
      expect((await loadEffectiveRepoConfigs(ORG, WS))[builtInKey]?.repoUrl).toBe(builtIn.repoUrl);
      // an edit of the built-in is refused with the reason, in both routes, instead of being written into that ignored row
      const viaSpaces = await spacesSave(builtInKey, builtIn, false);
      expect(viaSpaces.status).toBe(409);
      expect(viaSpaces.json.error).toContain("an older workspace profile holds its key");
      const viaAdmin = await adminSave(builtInKey, { config: builtIn });
      expect(viaAdmin.status).toBe(400);
      expect(viaAdmin.json.error).toContain("an older workspace profile holds its key");
      // resetting the built-in removes the old row, and then it can be changed
      expect((await http("POST", `/profiles/${builtInKey}/reset`, { actorUserId: USER })).status).toBe(200);
      expect(await row(builtInKey)).toBeNull();
    } finally {
      await prisma.sandboxRepoConfig.deleteMany({ where: { orgId: ORG, key: builtInKey } });
    }
  });

  it("an admin's override of a built-in has no workspace owner, whatever workspace the request names", async () => {
    const res = await adminSave(builtInKey, { config: { ...builtIn, description: "edited by an admin" }, workspaceId: WS });
    try {
      expect(res.status).toBe(200);
      expect((await row(builtInKey))?.workspaceId).toBeNull();
      const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
      expect((await loadEffectiveRepoConfigs(ORG, OTHER_WS))[builtInKey]?.description).toBe("edited by an admin");
      // another org keeps the code version
      expect((await loadEffectiveRepoConfigs(OTHER_ORG, OTHER_WS))[builtInKey]?.description).toBe(builtIn.description);
    } finally {
      await prisma.sandboxRepoConfig.deleteMany({ where: { orgId: ORG, key: builtInKey } });
    }
  });

  it("an org edits, switches off, switches on and resets a built-in for itself only", async () => {
    const { loadEffectiveRepoConfigs } = await import("../lib/sandbox-repo-configs.js");
    try {
      expect((await spacesSave(builtInKey, { ...builtIn, description: "edited for this org" }, false)).status).toBe(200);
      expect(await row(builtInKey)).toMatchObject({ orgId: ORG, workspaceId: null });
      expect((await spacesList()).find((p) => p.key === builtInKey)).toMatchObject({ overridden: true, config: { description: "edited for this org" } });
      expect((await loadEffectiveRepoConfigs(OTHER_ORG, WS))[builtInKey]?.description).toBe(builtIn.description);
      const off = (on: boolean) => http("POST", `/profiles/${builtInKey}/enabled`, { workspaceId: WS, actorUserId: USER, enabled: on });
      expect((await off(false)).status).toBe(200);
      expect((await loadEffectiveRepoConfigs(ORG, WS))[builtInKey]).toBeUndefined();
      expect((await loadEffectiveRepoConfigs(OTHER_ORG, WS))[builtInKey]).toBeDefined();
      expect((await off(true)).status).toBe(200);
      expect((await spacesList()).find((p) => p.key === builtInKey)?.enabled).toBe(true);
      expect((await http("POST", `/profiles/${builtInKey}/reset`, { actorUserId: USER, workspaceId: WS })).status).toBe(200);
      expect(await row(builtInKey)).toBeNull();
    } finally {
      await prisma.sandboxRepoConfig.deleteMany({ where: { orgId: ORG, key: builtInKey } });
    }
  });

  it("an old profile that holds a login comes back clean, and its owner can save it again", async () => {
    const old = key("old");
    // saved before the save check existed
    await prisma.sandboxRepoConfig.create({
      data: { orgId: ORG, key: old, workspaceId: WS, enabled: true, createdByUserId: USER, config: config(old, "https://deploy-bot:OLD-TOKEN@git.example.net/ws/app.git", "kata-workspace-template", ["https://bitbucket.example.net/projects/WS/repos/docs/browse"]) },
    });
    const listed = (await spacesList()).find((p) => p.key === old)!;
    expect(listed.config.repoUrl).toBe("https://git.example.net/ws/app.git");
    expect(JSON.stringify(listed)).not.toContain("OLD-TOKEN");
    expect(JSON.stringify(listed)).toContain("https://bitbucket.example.net/scm/WS/docs.git");
    // what Spaces does on an edit: send the address it was given back, with the edited fields
    const saved = await spacesSave(old, { ...listed.config, description: "edited by its owner" }, false);
    expect(saved.status).toBe(200);
    const stored = await row(old);
    expect(JSON.stringify(stored?.config)).not.toContain("OLD-TOKEN");
    expect((stored?.config as { description: string }).description).toBe("edited by its owner");
    // sending the raw stored address back, as before this change, is refused
    const raw = await spacesSave(old, config(old, "https://deploy-bot:OLD-TOKEN@git.example.net/ws/app.git"), false);
    expect(raw.status).toBe(400);
    expect(raw.json.error).toContain("repoUrl carries a login");
    expect(raw.json.error).not.toContain("OLD-TOKEN");
  });

  it("the template rule at save reads its record from the table", async () => {
    const team = key("team");
    const teamTemplate = `team-${tag}-template`;
    // a profile with no workspace owner, switched off: it still says what its template's disk holds
    await prisma.sandboxRepoConfig.create({ data: { orgId: ORG, key: team, workspaceId: null, enabled: false, config: config(team, "https://github.com/acme/team-code.git", teamTemplate) } });
    const mine = key("mine");
    const without = await spacesSave(mine, config(mine, "https://github.com/acme/mine.git", teamTemplate), true);
    expect(without.status).toBe(400);
    expect(without.json.error).toContain("github.com/acme/team-code");
    expect((await spacesSave(mine, config(mine, "https://github.com/acme/mine.git", teamTemplate, ["https://github.com/acme/team-code.git"]), true)).status).toBe(200);
    // a template nobody without an owner names
    const lost = key("lost");
    const unknown = await spacesSave(lost, config(lost, "https://github.com/acme/mine.git", `nobody-${tag}-template`), true);
    expect(unknown.status).toBe(400);
    expect(unknown.json.error).toContain("are not on record");
    // the plain template takes any repos
    expect((await spacesSave(lost, config(lost, "https://github.com/acme/mine.git", "kata-workspace-template", ["https://github.com/acme/other.git"]), true)).status).toBe(200);
    // an admin can change the unowned profile itself: the row being replaced is not held against it
    const admin = await adminSave(team, { config: config(team, "https://github.com/acme/team-code-renamed.git", teamTemplate), enabled: false });
    expect(admin.status).toBe(200);
  });
});
